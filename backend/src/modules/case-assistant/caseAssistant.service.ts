// Facade of the case-assistant module (docs/nora-case-assistant.md).

export {
  clearAssistantThread,
  decideAssistantProposal,
  getAssistantState,
  runAssistantTurn,
  type AssistantMessageView,
  type AssistantStateView,
  type CaseAssistantDeps,
  type CommandModeReason,
  type TurnView,
} from "./caseAssistant.turn";
export { caseAssistantLimits, type CaseAssistantLimits } from "./caseAssistant.limits";
export { managedCaseAssistantModel, type CaseAssistantModel } from "./caseAssistant.model";
export { caseReaderFor } from "./caseAssistant.reader";
export { CASE_ASSISTANT_READS } from "./caseAssistant.tools";
