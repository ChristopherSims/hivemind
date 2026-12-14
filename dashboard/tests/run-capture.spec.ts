import {test, expect} from "@playwright/test";
import {asCapture, captureSummary} from "../src/RunView";

// The cockpit's capture panel is fed by the run stream's own `capture_health`
// block. These are the two rules that keep it honest: nothing unmeasured may
// read as healthy, and a gap always names what it is missing.

test.describe("run cockpit capture contracts", () => {
  test("an absent or off-vocabulary block is unmeasured, never healthy", () => {
    expect(asCapture(undefined)).toBeNull();
    expect(asCapture(null)).toBeNull();
    expect(asCapture("healthy")).toBeNull();
    expect(asCapture({})?.state).toBe("unknown");
    expect(asCapture({state: "fine"})?.state).toBe("unknown");
    expect(asCapture({state: "healthy"})?.state).toBe("healthy");
    expect(captureSummary(null)).toContain("not reported");
    expect(captureSummary(asCapture({}))).toContain("unmeasured");
    // The three readings are distinct sentences, not one sentence with a colour.
    expect(captureSummary(asCapture({state: "healthy"}))).not.toContain("unmeasured");
    expect(captureSummary(asCapture({}))).not.toContain("healthy");
  });

  test("gap rows are structure only, and malformed rows are dropped", () => {
    const capture = asCapture({
      state: "gaps",
      missing_source_sequences: [
        {source_id: "runtime", from: 4, to: 7},
        {source_id: "", from: 1, to: 2},
        {source_id: "x", from: "1", to: 2},
        {source_id: "x", from: 1.5, to: 2},
        "nope",
      ],
      quarantined_event_count: 2,
    });
    expect(capture?.missing_source_sequences).toEqual([{source_id: "runtime", from: 4, to: 7}]);
    expect(capture?.quarantined_event_count).toBe(2);
    const summary = captureSummary(capture);
    expect(summary).toContain("1 missing source sequence");
    expect(summary).toContain("2 quarantined events");
  });

  test("a gap with no detail says so rather than claiming zero problems", () => {
    const summary = captureSummary(asCapture({state: "gaps"}));
    expect(summary).toContain("no detail");
    // A reported gap is never summarised as a clean state.
    expect(summary).not.toContain("no gaps");
  });

  test("truncation is surfaced, and singular/plural stay honest", () => {
    const capture = asCapture({
      state: "gaps",
      missing_source_sequences: [{source_id: "a", from: 1, to: 1}],
      missing_sequences_truncated: true,
      quarantined_event_count: 1,
    });
    expect(capture?.missing_sequences_truncated).toBe(true);
    expect(captureSummary(capture)).toContain("1 quarantined event");
    expect(captureSummary(capture)).not.toContain("1 quarantined events");
  });
});
