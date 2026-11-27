# Upload copy

**Title**

Preflight — rehearse a Flagsmith change before it ships (5,004 identities, explained)

**Description**

The film opens with Tanmay and the flag edit that started it: one rule change sent a VIP-only price to every customer, and the dashboard never showed who that was. Preflight rehearses the change against 5,004 real identities using Flagsmith's own flag engine, explains every affected user, audits targeting that can never fire, and gates the rollout in CI.

Built for WeMakeDevs × Flagsmith Toggle Wars, Track 03 — Build on Open Source Flagsmith.

What the film shows:

0:00 Hi, I'm Tanmay — one flag edit sent the VIP price to everyone
0:07 The dashboard showed the rule, not the 5,004 people
0:13 So I built Preflight: rehearse on live Flagsmith data
0:25 Why: every identity attributed to "left VIP"
0:34 The population: 5,004 dots, red is a different answer
0:45 "I've merged changes like that blind" + targeting audit
0:57 CI gate: exit 1 above a 15% blast radius
1:09 Rehearse. Explain. Audit. Gate. — I'm Tanmay

How it works: Preflight loads the environment document with a server-side SDK key, builds two Flagsmith EnvironmentModels (current and proposed), and evaluates the same identities against both. No targeting logic is reimplemented, so a simulated decision cannot drift from production. `verify` compares Preflight with the official @flagsmith/nodejs SDK identity by identity: zero divergences.

Repo: https://github.com/7dracoder/preflight
Stack: Node, Flagsmith engine, Vite, Three.js. Film built with Bang Motion (MIT).

**Tags**

flagsmith, feature flags, feature flag management, blast radius, change management, devops, ci/cd, open source, hackathon, toggle wars, preflight

**Thumbnail**

Use a frame at 0:37 (the full-frame population, headline "Every dot is a real identity.") or the end card at 1:19.
