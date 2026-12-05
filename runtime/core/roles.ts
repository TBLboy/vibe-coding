export const BUILD_AGENT = "vibe-build";
export const DESIGN_AGENT = "vibe-design";
export const REVIEWER_AGENT = "vibe-reviewer";

/** Agents allowed to implement and control the Task lifecycle. Privileges use an
 *  allow-list: an unknown or future Agent must not inherit them silently. */
export function isImplementationAgent(agent: string | undefined): boolean {
  return agent === BUILD_AGENT;
}

export function isReviewerAgent(agent: string | undefined): boolean {
  return agent === REVIEWER_AGENT;
}

/** Host-reported identity of a Session: only these two fields decide its role. */
export interface AgentSessionIdentity {
  /** Set for a child Session; a subagent never carries primary authority. */
  parentID?: string;
  agent?: string;
}

/** Workspace-sync eligibility. Deny-list on purpose (AUTH-06): any top-level
 *  Session that is not the read-only reviewer triggers sync, so a future primary
 *  Agent needs no role-list edit. */
export function isPrimarySession(session: AgentSessionIdentity | null | undefined): boolean {
  return session != null && typeof session === "object" && !Array.isArray(session)
    && !session.parentID && !isReviewerAgent(session.agent);
}

/** Implementation-side policy and mode changes (AUTH-01, AUTH-03). */
export function isImplementationSession(session: AgentSessionIdentity | null | undefined, callerAgent?: string): boolean {
  // Tool/permission events may supply the Agent when Session metadata omits it.
  // If both are present and disagree, neither grants implementation authority.
  return session != null && typeof session === "object" && !Array.isArray(session) && !session.parentID
    && (callerAgent === undefined || session.agent === undefined || callerAgent === session.agent)
    && isImplementationAgent(callerAgent ?? session.agent);
}
