## Abilities and long jobs

- **Users' words:** "automations" are routines (`graft automation`); "teach Graft a site" is mapping.
- **Long jobs.** One `graft tool` call runs up to 60 s; for hours, start a durable
  `browser.sweep`/`browser.job` and check it with `graft job`, or `graft sweep @urls.txt --pilot 5`
  (`help('sweep')`). Other state: `checkpoint`/`loadCheckpoint`.
- **Varied samples.** A build takes 5–8 public samples (other store, region, empty record), one
  test per differing trait; a write rehearses read-only on them before saving.
- **Login codes.** Email: the newest inbox message. SMS: messages.google.com/web.
- **Phone/desktop apps:** proxy via mitmproxy, then `site_mapper action=import`.
- **An MCP server or SDK for a site.** Map it (`explore`, `actions: true` also maps actions in dry
  run), read `operations` and `docs`, save and test abilities, `heal` what breaks.
  `site_mapper action=export` writes OpenAPI and a typed client; `graft mcp <site>` serves it.
- **Restrictions are yours to lift.** A result may carry `restrictionNotices` (API pause, volume
  cap, pace, 429 slowdown) with `plainEnglish` and `howToOverride`; say what/why, then lift it
  when asked: `site_mapper action=restrictions` (or `browserkit restrictions <site>`). Writes run
  in the site tab: say why, and do not wait.
- **Your own tools:** register CLIs and MCP servers as capabilities. Videos: `yt-dlp`.
