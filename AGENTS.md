<!-- hq:begin -->
<!-- Generated in rhizomatics/hq (lines/signalk/agents.md) and copied in by sync-admin: change it there, never here. -->

This repo is a Rhizomatics product on the [SignalK line](https://hq.rhizomatics.org.uk/lines/signalk/), run from
[Rhizomatics HQ](https://hq.rhizomatics.org.uk/). HQ's policies are the rules here, and this file adds only what is
particular to the repo. Read the policies a task touches before starting it:

- [Development](https://hq.rhizomatics.org.uk/policies/development/): How a change to a product is made and checked:
  recorded decisions first, tests, a running instance, the standard commands.
- [Design](https://hq.rhizomatics.org.uk/policies/design/): RFCs, design principles and roadmaps in each product repo's
  `docs/`, where decisions are written down, and pull requests checked against them.
- [Agent instructions](https://hq.rhizomatics.org.uk/policies/agent_instructions/): One AGENTS.md at each repo's root:
  HQ's block, then only what is particular to the repo. No CLAUDE.md, symlinks or copied agents.
- [SignalK Alignment](https://hq.rhizomatics.org.uk/policies/signalk-alignment/): SignalK plugins as exemplary citizens:
  TypeScript, npm release conventions, tested across six months of releases.
- [SignalK Versions](https://hq.rhizomatics.org.uk/policies/signalk_versions/): Support a rolling six months of
  signalk-server releases, and the Node versions they need.
- See also the [SignalK strategy](https://hq.rhizomatics.org.uk/strategies/signalk/) for where the line is heading, and
  [every policy](https://hq.rhizomatics.org.uk/policies/).

<!-- hq:end -->

## BLE Sensors (Passive)

Republishes the readings of known BLE sensors to SignalK, from their advertisements only, through the server's BLE
Manager API: it never opens a GATT connection or talks to Bluetooth hardware itself, by design. How it works, and why:
[docs/developer/architecture.md](docs/developer/architecture.md). Read it before changing a decoder, a path or the
config screen, and keep it up to date when they change.

- No build step: the server loads `index.js`.
- `lib/sensor-manager.js` is the BLE Manager glue, left out of the coverage target. Check it on a running server,
  2.31.0 or later with a BLE provider (a local BlueZ adapter is enough).
