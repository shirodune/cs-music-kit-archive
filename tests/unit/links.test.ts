import { describe, expect, test } from "vitest";
import { collectLinks } from "../../scripts/data/links.ts";

const site = (url: string) => [{ kind: "official" as const, url }];

describe("MusicBrainz links", () => {
  test("DATA-4c an artist MusicBrainz does not answer for keeps the links of the last fetch", async () => {
    const result = await collectLinks(
      ["a", "b", "c"],
      async (mbid) => {
        if (mbid === "b") throw new Error("503 MusicBrainz artist b");
        return site(`https://${mbid}.example/new`);
      },
      { b: site("https://b.example/old") },
    );
    expect(result.links).toEqual({
      a: site("https://a.example/new"),
      b: site("https://b.example/old"),
      c: site("https://c.example/new"),
    });
    expect(result.stale).toEqual(["b"]);
  });

  test("DATA-4c after three artists in a row without an answer, MusicBrainz is not asked again", async () => {
    const asked: string[] = [];
    const result = await collectLinks(
      ["a", "b", "c", "d", "new"],
      async (mbid) => {
        asked.push(mbid);
        throw new Error(`503 MusicBrainz artist ${mbid}`);
      },
      { a: site("https://a.example"), b: site("https://b.example"), c: site("https://c.example"), d: [] },
    );
    expect(asked).toEqual(["a", "b", "c"]);
    expect(result.stale).toEqual(["a", "b", "c", "d", "new"]);
    // A new artist has no links to keep, so the build reports it.
    expect(Object.keys(result.links)).toEqual(["a", "b", "c", "d"]);
  });
});
