from collections.abc import Awaitable, Callable, Mapping, Sequence
from typing import Annotated, Any, cast

from langchain.agents import create_agent
from langchain.agents.middleware import (
    AgentMiddleware,
    AgentState,
    before_agent,
)
from langchain.agents.middleware.types import (
    ModelCallResult,
    ModelRequest,
    ModelResponse,
)
from langchain_core.messages import (
    AnyMessage,
    BaseMessage,
    HumanMessage,
    ToolMessage,
)
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import RunnableConfig

from langgraph.config import get_config
from langgraph.graph.state import CompiledStateGraph
from langgraph.runtime import Runtime

# Absolute imports required: Aegra loads this file by path (outside the
# package), so relative imports would fail at server startup.
from svelte_langgraph.feedback.provenance import RunStampMiddleware
from svelte_langgraph.models import get_chat_model
from svelte_langgraph.phase import DEFAULT_PHASE, VALID_PHASES, Phase
from svelte_langgraph.reducers import last_value
from svelte_langgraph.tools import get_tools


# AgentState is generic over the structured-response type since langchain 1.3;
# we don't use response_format, hence None.
class AgentExtendedState(AgentState[None]):
    # `last_value` resolves two `change_phase` tool calls in one assistant
    # message (parallel tool calls) deterministically to the most recent
    # write, instead of LangGraph raising InvalidUpdateError -- see
    # reducers.py for the mechanism.
    phase: Annotated[Phase, last_value]


SYSTEM_PROMPT = "You are a helpful assistant."
USER_NAME_PROMPT = " Address the user as {user_name}."
INITIAL_MESSAGE = "Hi, how are you doing?"


def get_prompt_template(with_user_name: bool) -> ChatPromptTemplate:
    system_prompt = SYSTEM_PROMPT + (USER_NAME_PROMPT if with_user_name else "")
    return ChatPromptTemplate(
        [
            ("system", system_prompt),
            ("system", "Current phase: {phase}"),
            ("ai", INITIAL_MESSAGE),
        ]
    )


def get_user_name(config: RunnableConfig) -> str | None:
    """The user's name from the verified access token, or None.

    Read from `configurable.langgraph_auth_user`, which Aegra sets on every run
    from the auth handler's result; a client cannot override it. Never read
    identity from client-supplied `configurable` keys. Aegra fills
    `display_name` with the identity when the token has no name, so a name
    equal to the identity counts as no name.
    """
    user = (config.get("configurable") or {}).get("langgraph_auth_user")
    if user is None:
        return None
    if isinstance(user, Mapping):
        name, identity = user.get("display_name"), user.get("identity")
    else:
        name = getattr(user, "display_name", None)
        identity = getattr(user, "identity", None)
    if not isinstance(name, str) or not name.strip() or name == identity:
        return None
    return name


def get_prompt(
    state: AgentExtendedState, config: RunnableConfig
) -> Sequence[BaseMessage]:
    assert "configurable" in config
    assert isinstance(state["messages"], list)

    phase = state.get("phase")
    if phase is None:
        phase = DEFAULT_PHASE

    user_name = get_user_name(config)
    template = get_prompt_template(with_user_name=user_name is not None)
    variables: dict[str, Any] = {"phase": phase}
    if user_name is not None:
        variables["user_name"] = user_name

    return template.format_messages(**variables) + state["messages"]


@before_agent(can_jump_to=["end"], state_schema=AgentExtendedState)
def phase_gate(state: AgentExtendedState, runtime: Runtime) -> dict | None:
    """Validate phase and decide whether this run should reach the model.

    A missing phase defaults to DEFAULT_PHASE (absence isn't invalid input),
    but an invalid value raises. This fails fast by design: the bad value is
    already checkpointed before this hook runs, so message-only submits keep
    failing until a valid phase write lands — surfacing the caller bug loudly
    instead of silently coercing it away.

    The run ends without a model call when:

    - The frontend marks a state-only submit (`stateSync`'s `field.set()`) via
      `configurable.state_only_submit`, passed through `RunnableConfig` rather
      than graph state so it's per-invocation and never persisted to the
      checkpoint.
    - The last message is neither a HumanMessage nor a ToolMessage. A
      field-only submit never adds a message, but accumulated *checkpoint*
      state can still end in a HumanMessage left over from a prior run that
      was cancelled or failed before the agent produced an AI reply. Looking
      only at `state["messages"]` can't tell that apart from a genuine new
      submission, hence the explicit marker above.

    A ToolMessage last means "finish the open turn": a run was cut off after a
    tool result, before the model answered it. Retry resends the question
    with the same id, which replaces it in place, so the tail stays the tool
    result. An AI message last means the turn is answered, so the run ends.
    """
    update: dict = {}

    phase = state.get("phase")
    if phase is None:
        update["phase"] = DEFAULT_PHASE
    elif phase not in VALID_PHASES:
        raise ValueError(
            f"Invalid phase {phase!r}. Must be one of: {sorted(VALID_PHASES)}"
        )

    if get_config().get("configurable", {}).get("state_only_submit"):
        update["jump_to"] = "end"
        return update

    messages = state.get("messages", [])
    if not messages or not isinstance(messages[-1], (HumanMessage, ToolMessage)):
        update["jump_to"] = "end"
        return update

    return update or None


class PromptMiddleware(AgentMiddleware[AgentExtendedState, None, Any]):
    """Build the model input with get_prompt (system prompts + injected phase
    message + AI greeting + state messages), replacing the agent's default
    system-prompt handling."""

    def _request_with_prompt(self, request: ModelRequest) -> ModelRequest:
        state = cast(AgentExtendedState, request.state)
        return request.override(
            system_message=None,
            messages=cast(list[AnyMessage], list(get_prompt(state, get_config()))),
        )

    def wrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], ModelResponse],
    ) -> ModelCallResult:
        return handler(self._request_with_prompt(request))

    async def awrap_model_call(
        self,
        request: ModelRequest,
        handler: Callable[[ModelRequest], Awaitable[ModelResponse]],
    ) -> ModelCallResult:
        return await handler(self._request_with_prompt(request))


def make_graph(
    config: RunnableConfig,
) -> CompiledStateGraph:
    return create_agent(
        model=get_chat_model(),
        tools=get_tools(),
        middleware=[phase_gate, PromptMiddleware(), RunStampMiddleware()],
        state_schema=AgentExtendedState,
    )
