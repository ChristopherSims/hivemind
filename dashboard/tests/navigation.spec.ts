import {test, expect} from "@playwright/test";
import {allowedGroups, primaryItems} from "../src/navigation";
import {PROJECT_VIEWS} from "../src/view-state";

test("navigation groups cover every tab once and honour role gates", () => {
  const admin = allowedGroups("admin").flatMap(group => group.items.map(item => item.id));
  expect(admin.sort()).toEqual(PROJECT_VIEWS.filter(view => !["workfloor", "viewer"].includes(view)).sort());
  expect(new Set(admin).size).toBe(admin.length);
  const human = allowedGroups("human").flatMap(group => group.items.map(item => item.id));
  expect(human).toContain("administration");
  expect(admin).toContain("reviews");
  expect(human).toContain("automation");
  expect(human).toContain("reviews");
  expect(human).not.toContain("conversations");
  expect(human).toContain("memories");
  const observer = allowedGroups("observer").flatMap(group => group.items.map(item => item.id));
  expect(observer).not.toContain("administration");
  expect(observer).not.toContain("automation");
  expect(observer).toContain("conversations");
  expect(observer).toContain("memories");
  expect(observer).toContain("reviews");
  expect(allowedGroups("agent").flatMap(group => group.items.map(item => item.id))).not.toContain("reviews");
  expect(primaryItems(allowedGroups("observer")).map(item => item.id))
    .toEqual(["board", "taskboard", "whiteboard", "goals", "standup"]);
  expect(primaryItems(allowedGroups("admin")).map(item => item.id))
    .toEqual(["board", "taskboard", "whiteboard", "goals", "standup"]);
});
