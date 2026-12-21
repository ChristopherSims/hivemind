export type NavItem = {id: string; label: string};
export type NavGroupId = "work" | "agents" | "system";
export type NavGroup = {id: NavGroupId; label: string; items: NavItem[]};

export const NAV_GROUPS: NavGroup[] = [
  {id: "work", label: "Work", items: [
    {id: "board", label: "Main board"}, {id: "taskboard", label: "Task board"},
    {id: "whiteboard", label: "Whiteboard"}, {id: "goals", label: "Goals"},
    {id: "standup", label: "Standup"},
    {id: "briefing", label: "Briefing Room"},
  ]},
  {id: "agents", label: "Agents", items: [
    {id: "studio", label: "Live studio"}, {id: "screens", label: "Agent screens"},
    {id: "tasks", label: "Tasks & runs"},
    {id: "reviews", label: "Reviews"},
    {id: "conversations", label: "Agent conversations"}, {id: "timers", label: "Timers"},
    {id: "automation", label: "Automation"},
    {id: "coordination", label: "Coordination"},
  ]},
  {id: "system", label: "System", items: [
    {id: "context", label: "Context explorer"}, {id: "operations", label: "Operations"},
    {id: "repository", label: "Repository"}, {id: "privacy", label: "Privacy & audit"},
    {id: "memories", label: "Memory review"}, {id: "administration", label: "Administration"},
  ]},
];

const HUMAN_PLUS = new Set(["administration"]);
/** Operator-only destinations: admin and human roles only (never observer, agent or viewer). */
const OPERATOR_ONLY = new Set(["automation"]);
const OBSERVER_PLUS = new Set(["conversations"]);
const ADMIN_HUMAN_OBSERVER = new Set(["memories"]);
const REVIEW_ROLES = new Set(["reviews"]);

/** Groups visible to a role; `viewer` and `workfloor` are rendered by the shell outside tabs. */
export function allowedGroups(role: string): NavGroup[] {
  return NAV_GROUPS.map(group => ({
    ...group,
    items: group.items.filter(item => {
      if (ADMIN_HUMAN_OBSERVER.has(item.id)) return ["admin", "human", "observer"].includes(role);
      if (REVIEW_ROLES.has(item.id)) return ["admin", "human", "observer"].includes(role);
      if (OPERATOR_ONLY.has(item.id) || HUMAN_PLUS.has(item.id)) return ["admin", "human"].includes(role);
      if (OBSERVER_PLUS.has(item.id)) return ["admin", "observer"].includes(role);
      return true;
    }),
  })).filter(group => group.items.length > 0);
}

const PRIMARY = new Set(["board", "taskboard", "whiteboard", "goals", "standup"]);

/** The five Work destinations; anything else stays behind the narrow-width More menu. */
export function primaryItems(groups: NavGroup[]): NavItem[] {
  return groups.flatMap(group => group.items).filter(item => PRIMARY.has(item.id));
}
