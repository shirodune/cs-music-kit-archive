// pnpm data:links — fetch each artist's links from MusicBrainz into data/upstream/musicbrainz.json (spec: PROD-20, DATA-4).
// Reads the `musicbrainzId` of every artist in data/curated/artists.json. Keeps one link of each kind the artist
// page shows, from relations that have not ended. When MusicBrainz does not answer for an artist, the artist keeps
// the links from the last run, with a warning, so that a MusicBrainz outage does not stop the weekly sync (DATA-4c).
// Usage: node scripts/data/links.ts

import { LINK_KINDS, type LinkKind } from "../../src/data/schema.ts";
import { readJson, writeJson } from "./json.ts";

const ROOT = new URL("../../data/", import.meta.url);

// DATA-4: a User-Agent in the form MusicBrainz asks for ("Application/version ( contact )"), requests at least
// 1.1 seconds apart. The contact is the repository, where its issues reach the maintainer.
const headers = {
  "User-Agent": "cs-music-kit-archive/1.0 ( https://github.com/shirodune/cs-music-kit-archive )",
  Accept: "application/json",
};
const SPACING_MS = 1100;

interface Relation {
  type: string;
  ended: boolean;
  url?: { resource: string };
}

function kindOf(type: string, url: URL): LinkKind | null {
  if (type === "official homepage") return "official";
  if (type === "bandcamp") return "bandcamp";
  if (type === "soundcloud") return "soundcloud";
  if (type === "youtube" && url.host !== "music.youtube.com") return "youtube";
  if (url.host === "open.spotify.com" && url.pathname.startsWith("/artist/")) return "spotify";
  if (url.host === "music.apple.com") return "apple-music";
  return null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function links(mbid: string): Promise<{ kind: LinkKind; url: string }[]> {
  for (let attempt = 1; ; attempt++) {
    // A network error is retried like a 503; after the last attempt it is thrown.
    const response = await fetch(`https://musicbrainz.org/ws/2/artist/${mbid}?inc=url-rels&fmt=json`, {
      headers,
    }).catch((error: unknown) => {
      if (attempt >= 4) throw error;
      return null;
    });
    if (response?.ok) {
      const { relations = [] } = (await response.json()) as { relations?: Relation[] };
      // The first of each kind in URL order, so the result does not depend on the order MusicBrainz returns.
      const found = new Map<LinkKind, string>();
      const current = relations
        .flatMap((r) => (!r.ended && r.url ? [{ type: r.type, url: r.url.resource }] : []))
        .sort((a, b) => a.url.localeCompare(b.url));
      for (const { type, url } of current) {
        const kind = kindOf(type, new URL(url));
        if (kind && !found.has(kind)) found.set(kind, url);
      }
      return LINK_KINDS.flatMap((kind) => {
        const url = found.get(kind);
        return url ? [{ kind, url }] : [];
      });
    }
    // MusicBrainz answers 503 when requests come too fast; other client errors will not change on a retry.
    const status = response?.status ?? 0;
    const clientError = status >= 400 && status < 500 && status !== 429;
    if (response && (attempt >= 4 || clientError)) throw new Error(`${status} MusicBrainz artist ${mbid}`);
    await sleep(SPACING_MS * 3 * attempt);
  }
}

type Links = { kind: LinkKind; url: string }[];

/** After this many artists in a row without an answer, MusicBrainz is taken to be down and is not asked again. */
const GIVE_UP_AFTER = 3;

/**
 * The links of every MusicBrainz ID, in order. An ID MusicBrainz does not answer for keeps its links from `previous`
 * and is listed in `stale`; a new ID without an answer is left out, so `pnpm data:build` reports it.
 */
export async function collectLinks(
  mbids: string[],
  fetchLinks: (mbid: string) => Promise<Links>,
  previous: Record<string, Links>,
): Promise<{ links: Record<string, Links>; stale: string[]; errors: string[] }> {
  const links: Record<string, Links> = {};
  const stale: string[] = [];
  const errors: string[] = [];
  let failedInARow = 0;
  for (const mbid of new Set(mbids)) {
    if (failedInARow < GIVE_UP_AFTER) {
      try {
        links[mbid] = await fetchLinks(mbid);
        failedInARow = 0;
        continue;
      } catch (error) {
        failedInARow++;
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    stale.push(mbid);
    const kept = previous[mbid];
    if (kept) links[mbid] = kept;
  }
  return { links, stale, errors };
}

if (import.meta.main) {
  const artists = await readJson<{ musicbrainzId: string | null }[]>(new URL("curated/artists.json", ROOT));
  const file = new URL("upstream/musicbrainz.json", ROOT);
  const previous = await readJson<Record<string, Links>>(file).catch(() => ({}));
  const mbids = artists.flatMap((a) => (a.musicbrainzId ? [a.musicbrainzId] : []));
  const result = await collectLinks(
    mbids,
    async (mbid) => {
      const found = await links(mbid);
      await sleep(SPACING_MS);
      return found;
    },
    previous,
  );
  await writeJson(file, result.links);
  console.log(`Fetched links for ${Object.keys(result.links).length - result.stale.length} MusicBrainz artists.`);
  if (result.stale.length > 0) {
    // A warning annotation in GitHub Actions, so the run shows it without failing.
    const prefix = process.env.GITHUB_ACTIONS ? "::warning::" : "warning: ";
    console.log(
      `${prefix}MusicBrainz did not answer (${result.errors.join("; ")}). ${result.stale.length} artists keep the links of the last run.`,
    );
  }
}
