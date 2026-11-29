import { describe, expect, it } from "vitest";
import { redact, rehydrate, unknownPlaceholders } from "./redact";
import { SAMPLE_NOTES } from "./sample";

describe("redact", () => {
  it("catches emails, phones, record numbers and dates of birth without a model", () => {
    const { text, redactions } = redact(SAMPLE_NOTES);
    expect(text).not.toContain("lily.chen@example.com");
    expect(text).not.toContain("0412 555 019");
    expect(text).not.toContain("RFC-448213");
    expect(text).not.toContain("04/12/1951");
    expect(redactions.map((r) => r.kind)).toEqual(expect.arrayContaining(["EMAIL", "PHONE", "ID", "DATE_OF_BIRTH"]));
  });

  it("keeps medical content intact", () => {
    const { text } = redact(SAMPLE_NOTES);
    for (const keep of ["metformin", "penicillin", "3 weeks ago", "dizzy", "early October"]) {
      expect(text).toContain(keep);
    }
  });

  it("replaces model-flagged spans, longest first, with stable placeholders", () => {
    const { text, redactions } = redact("Margaret Chen saw Dr. Alvarez. Margaret Chen felt dizzy. Margaret was tired.", [
      { text: "Margaret", kind: "NAME" },
      { text: "Margaret Chen", kind: "NAME" },
      { text: "Alvarez", kind: "NAME" },
    ]);
    expect(text).toBe("[NAME_2] saw [NAME_1]. [NAME_2] felt dizzy. [NAME_3] was tired.");
    expect(redactions).toHaveLength(3);
  });

  it("ignores spans that are already placeholders or too short", () => {
    const { redactions } = redact("A note", [
      { text: "[NAME_1]", kind: "NAME" },
      { text: "A", kind: "NAME" },
    ]);
    expect(redactions).toHaveLength(0);
  });

  it("round-trips through rehydrate", () => {
    const flagged = [
      { text: "Margaret Chen", kind: "NAME" as const },
      { text: "Riverside Family Clinic", kind: "ADDRESS" as const },
      { text: "27 Elm Grove", kind: "ADDRESS" as const },
      { text: "Lily", kind: "NAME" as const },
      { text: "Alvarez", kind: "NAME" as const },
    ];
    const { text, redactions } = redact(SAMPLE_NOTES, flagged);
    for (const f of flagged) expect(text).not.toContain(f.text);
    expect(rehydrate(text, redactions)).toBe(SAMPLE_NOTES);
  });

  it("flags placeholders the cloud invented", () => {
    const { redactions } = redact("Call 0412 555 019", []);
    expect(unknownPlaceholders("Call [PHONE_1] or [NAME_9]", redactions)).toEqual(["[NAME_9]"]);
  });

  it("catches titled and relation names even when the model misses them", () => {
    const { text } = redact(SAMPLE_NOTES, [{ text: "Margaret Chen", kind: "NAME" }]);
    expect(text).not.toContain("Lily");
    expect(text).not.toContain("Alvarez");
    expect(text).toContain("her daughter [NAME_");
  });

  it("ignores day and month names and digit-less dates the model mislabels", () => {
    const { text, redactions } = redact(SAMPLE_NOTES, [
      { text: "October", kind: "DATE_OF_BIRTH" },
      { text: "Sunday", kind: "DATE_OF_BIRTH" },
      { text: "early October", kind: "DATE_OF_BIRTH" },
      { text: "Thursday", kind: "OTHER" },
    ]);
    expect(text).toContain("early October");
    expect(text).toContain("Last Sunday");
    expect(text).toContain("appointment Thursday");
    expect(redactions.some((r) => /october|sunday|thursday/i.test(r.original))).toBe(false);
  });
});
