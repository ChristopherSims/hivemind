import {test, expect} from "@playwright/test";
import {
  asBriefingDetail, asBriefingRoom, fileUrl, httpUrl, imageUrl, mediaId,
  orderedAgents, progressValue, summaryFor, updatedLabel,
} from "../src/briefing-model";

test.describe("briefing-model contract", () => {
  test("normalizes a room payload and drops malformed rows", () => {
    const room = asBriefingRoom({
      project_id: "proj-1",
      agents: [{id: "agent-1", display_name: "Ada", zone: "Build"},
               {display_name: "No id"}, {id: "agent-2", display_name: ""}],
      pages: [{page_id: "briefing_page_agent-1", agent_id: "agent-1",
               agent: {id: "agent-1", display_name: "Ada", zone: "Build"},
               title: "Build", summary: null, block_count: 3, revision: 2,
               updated_at: 1797700500, author: {kind: "agent", agent_id: "agent-1"}},
              {page_id: "", agent_id: "agent-2"}],
      truncated: true,
      generated_at: 1797700600,
    });
    expect(room).not.toBeNull();
    expect(room!.agents.map(a => a.id)).toEqual(["agent-1", "agent-2"]);
    expect(room!.agents[1].display_name).toBe("agent-2");
    expect(room!.pages).toHaveLength(1);
    expect(room!.pages[0].updated_at).toBe(1797700500);
    expect(room!.truncated).toBe(true);
    expect(summaryFor(room, "agent-1")?.title).toBe("Build");
    expect(summaryFor(room, "agent-2")).toBeNull();
    expect(asBriefingRoom({agents: []})).toBeNull();
    expect(asBriefingRoom(null)).toBeNull();
  });

  test("normalizes detail payloads for published and unpublished agents", () => {
    const hidden = asBriefingDetail({agent: {id: "agent-2", display_name: "Bram", zone: null},
      published: false, page: null});
    expect(hidden).toEqual({agent: {id: "agent-2", display_name: "Bram", zone: null},
      published: false, page: null, revisions: [], responses: [], update_request: null});
    const shown = asBriefingDetail({
      agent: {id: "agent-1", display_name: "Ada", zone: "Build"},
      published: true,
      page: {id: "briefing_page_agent-1", project_id: "proj-1", agent_id: "agent-1",
        agent: null, title: "T", summary: null, revision: 1, created_at: 1, updated_at: 2,
        author: {kind: "agent", agent_id: "agent-1"},
        blocks: [{type: "markdown", content: "hi"}, {nope: true}, {"type": 7}],
        attachments: {"chat_image_abcd1234": {id: "chat_image_abcd1234", kind: "image",
          media_type: "image/png", width: 24, height: 16, size_bytes: 99}}},
    });
    expect(shown?.published).toBe(true);
    expect(shown?.page?.blocks).toEqual([{type: "markdown", content: "hi"}]);
    expect(shown?.page?.attachments["chat_image_abcd1234"].width).toBe(24);
    expect(shown?.revisions).toEqual([]);
    expect(shown?.responses).toEqual([]);
    expect(shown?.update_request).toBeNull();
    expect(asBriefingDetail({published: true, page: null})).toBeNull();
    expect(asBriefingDetail("nope")).toBeNull();
  });

  test("normalizes v3 revisions, responses and the update request", () => {
    const detail = asBriefingDetail({
      agent: {id: "agent-1", display_name: "Ada", zone: "Build"},
      published: true,
      page: {id: "briefing_page_agent-1", project_id: "proj-1", agent_id: "agent-1",
        title: "Latest", summary: null, revision: 3, blocks: [], attachments: {}},
      revisions: [
        {revision: 3, title: "Latest", summary: "Now", updated_at: 1797700500,
          author: {kind: "agent", agent_id: "agent-1"}, block_count: 2, current: true},
        {revision: 2, title: "Older", summary: null, updated_at: 1797700400,
          author: {kind: "operator", role: "admin"}, block_count: 1, current: false},
        {title: "Missing revision"},
        {revision: 0, title: "Zero revision"},
        "nope",
      ],
      responses: [
        {id: "res-1", revision: 3, text: "Looks good",
          author: {kind: "operator", role: "human"}, created_at: "2026-12-19T00:00:00Z",
          project_id: "proj-1", page_id: "briefing_page_agent-1"},
        {id: "", revision: 3, text: "Missing id"},
        {id: "res-2", revision: 3, text: "   "},
        null,
      ],
      update_request: {id: "req-1", note: "Refresh the render",
        author: {kind: "operator", role: "admin", user_hash: "uh"},
        created_at: "2026-12-19T00:05:00Z", revision: 3, project_id: "proj-1"},
    });
    expect(detail).not.toBeNull();
    expect(detail!.revisions).toEqual([
      {revision: 3, updated_at: 1797700500,
        author: {kind: "agent", agent_id: "agent-1"}, block_count: 2,
        title: "Latest", summary: "Now", current: true},
      {revision: 2, updated_at: 1797700400,
        author: {kind: "operator", role: "admin"}, block_count: 1,
        title: "Older", summary: null, current: false},
    ]);
    expect(detail!.responses).toEqual([
      {id: "res-1", revision: 3, text: "Looks good",
        author: {kind: "operator", role: "human"}, created_at: "2026-12-19T00:00:00Z"},
    ]);
    expect(detail!.update_request).toEqual({
      id: "req-1", note: "Refresh the render",
      author: {kind: "operator", role: "admin", user_hash: "uh"},
      created_at: "2026-12-19T00:05:00Z",
    });
    const unpublished = asBriefingDetail({
      agent: {id: "agent-2", display_name: "Bram", zone: null},
      published: false, page: null, revisions: null, responses: null,
      update_request: {id: "req-2", note: "", author: {kind: "operator", role: "human"},
        created_at: "2026-12-19T00:06:00Z"},
    });
    expect(unpublished?.revisions).toEqual([]);
    expect(unpublished?.responses).toEqual([]);
    expect(unpublished?.update_request?.id).toBe("req-2");
    expect(unpublished?.update_request?.note).toBe("");
    expect(asBriefingDetail({agent: null, published: false, page: null,
      update_request: {note: "No id"}})?.update_request).toBeNull();
    expect(asBriefingDetail({agent: null, published: false, page: null,
      update_request: "nope"})?.update_request).toBeNull();
  });

  test("orders agents by most recently updated page, then unpublished canonically", () => {
    const room = asBriefingRoom({
      project_id: "proj-1",
      agents: [
        {id: "agent-1", display_name: "Ada", zone: "Build"},
        {id: "agent-2", display_name: "Bram", zone: null},
        {id: "agent-3", display_name: "Cleo", zone: "Ops"},
        {id: "agent-4", display_name: "Dax", zone: "Build"},
      ],
      pages: [
        {page_id: "briefing_page_agent-1", agent_id: "agent-1", updated_at: 100},
        {page_id: "briefing_page_agent-3", agent_id: "agent-3", updated_at: null},
        {page_id: "briefing_page_agent-4", agent_id: "agent-4", updated_at: 300},
        {page_id: "briefing_page_ghost", agent_id: "ghost", updated_at: 999},
      ],
    });
    expect(orderedAgents(room).map(agent => agent.id))
      .toEqual(["agent-4", "agent-1", "agent-3", "agent-2"]);
    const tied = asBriefingRoom({
      project_id: "proj-1",
      agents: [
        {id: "agent-1", display_name: "Ada", zone: null},
        {id: "agent-4", display_name: "Dax", zone: null},
      ],
      pages: [
        {page_id: "briefing_page_agent-1", agent_id: "agent-1", updated_at: 100},
        {page_id: "briefing_page_agent-4", agent_id: "agent-4", updated_at: 100},
      ],
    });
    expect(orderedAgents(tied).map(agent => agent.id)).toEqual(["agent-1", "agent-4"]);
    const unpublished = asBriefingRoom({
      project_id: "proj-1",
      agents: [
        {id: "agent-2", display_name: "Bram", zone: null},
        {id: "agent-5", display_name: "Eli", zone: null},
      ],
      pages: [],
    });
    expect(orderedAgents(unpublished).map(agent => agent.id)).toEqual(["agent-2", "agent-5"]);
    expect(orderedAgents(null)).toEqual([]);
  });

  test("validates URLs, attachment ids and progress values", () => {
    expect(httpUrl("https://example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(httpUrl("http://example.com")).toBe("http://example.com/");
    expect(httpUrl("javascript:alert(1)")).toBeNull();
    expect(httpUrl("ftp://example.com")).toBeNull();
    expect(httpUrl("https://example.com/a b")).toBeNull();
    expect(httpUrl("https://exa\nmple.com")).toBeNull();
    expect(httpUrl(42)).toBeNull();
    expect(imageUrl("chat_image_abcd1234")).toBe("/v1/chat-images/chat_image_abcd1234");
    expect(imageUrl("chat_image_demo")).toBeNull();
    expect(imageUrl("javascript:alert(1)")).toBeNull();
    expect(mediaId("chat_media_abcd1234")).toBe("chat_media_abcd1234");
    expect(mediaId("chat_image_abcd1234")).toBeNull();
    expect(fileUrl("chat_file_abcd1234")).toBe("/v1/chat-files/chat_file_abcd1234");
    expect(fileUrl("../etc/passwd")).toBeNull();
    expect(progressValue(0)).toBe(0);
    expect(progressValue(85.4)).toBe(85);
    expect(progressValue(100)).toBe(100);
    expect(progressValue(101)).toBeNull();
    expect(progressValue(-1)).toBeNull();
    expect(progressValue("50")).toBeNull();
    expect(progressValue(Number.NaN)).toBeNull();
  });

  test("formats epoch-second update labels and never fabricates a time", () => {
    const now = 1_797_700_600_000;
    expect(updatedLabel(1_797_700_580, now)).toBe("Updated just now");
    expect(updatedLabel(1_797_700_600 - 15 * 60, now)).toBe("Updated 15 min ago");
    expect(updatedLabel(1_797_700_600 - 5 * 3600, now)).toBe("Updated 5 h ago");
    expect(updatedLabel(1_797_700_600 - 3 * 86400, now)).toBe("Updated 3 d ago");
    expect(updatedLabel(null, now)).toBe("Update time unknown");
    expect(updatedLabel("2026-12-19T00:00:00Z", now)).toBe("Update time unknown");
  });
});
