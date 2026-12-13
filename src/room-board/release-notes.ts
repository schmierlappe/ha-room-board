/* Release notes from GitHub, where Home Assistant has none: the
   Marketplace (what HACS became in 2026.11) gives its cards and
   integrations a release link but no notes. Only the public repository and
   tag go to GitHub, and only when a row's notes are opened. */
const githubCache = new Map<string, Promise<string>>();

export function githubRelease(url: string, version: string): { repo: string; tags: string[] } | undefined {
  const m = url.match(/^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)(?:\/releases(?:\/tag\/([^/?#]+))?)?\/?(?:[?#].*)?$/i);
  if (!m) return undefined;
  const repo = `${m[1]}/${m[2]!.replace(/\.git$/i, "")}`;
  const tagged = m[3] ? decodeURIComponent(m[3]) : "";
  const tags = [tagged, version, version && !version.startsWith("v") ? `v${version}` : version.replace(/^v/, "")].filter(Boolean);
  return { repo, tags: [...new Set(tags)] };
}

export function githubNotes(url: string, version: string): Promise<string> {
  const release = githubRelease(url, version);
  if (!release) return Promise.resolve("");
  const key = `${release.repo}@${release.tags[0]}`;
  const known = githubCache.get(key);
  if (known) return known;
  const ask = (async () => {
    for (const tag of release.tags) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const reply = await fetch(`https://api.github.com/repos/${release.repo}/releases/tags/${encodeURIComponent(tag)}`, {
          headers: { Accept: "application/vnd.github+json" },
          signal: controller.signal,
        });
        if (reply.status === 404) continue;
        if (!reply.ok) return "";
        const body = (await reply.json())?.body;
        return typeof body === "string" ? body : "";
      } catch {
        return "";
      } finally {
        clearTimeout(timer);
      }
    }
    return "";
  })();
  githubCache.set(key, ask);
  /* A failure (offline, GitHub's hourly limit) is asked again next time. */
  void ask.then((text) => !text && githubCache.delete(key));
  return ask;
}
