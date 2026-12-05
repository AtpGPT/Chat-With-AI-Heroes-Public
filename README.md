# Chat With AI Heroes

A Windows desktop app that lets two AI models answer a question independently, review each other's proposals, and show the user where they agree and why. The user can choose a lead model to develop an idea while the other reviews it.

![The Japanese discussion screen showing a joint recommendation, alternatives and each model's reasoning](docs/manual-src/img/result-deep.jpg)

In this example, the user is choosing a first app to build in a month. Both models recommend a diary app. The screen keeps alternatives such as a habit tracker alongside the recommendation, so the user can compare their reasoning before choosing a direction.

## How a discussion works

1. Each model receives the same question and writes an independent answer.
2. Each reads the other's proposals and explains which points it would adopt. The app groups the results, including disagreements.
3. The user can ask for another round, choose a lead author for a draft, or export the discussion as Markdown.

Version 4.2.1 supports OpenAI and Anthropic through the user's own API keys. Conversation history is stored locally. A live discussion sends the relevant prompts to the selected providers and uses their paid APIs. The interface is in Japanese.

## Explore the source

- [Discussion rounds](server/council/rounds.ts) and [review loop](server/council/review-loop.ts)
- [Model API calls](server/providers/api.ts)
- [Discussion interface](web/src/components/CouncilCards.tsx)
- [An offline test that exercises a complete discussion](test/v420-engine.test.ts)

## Build and run on Windows x64

Clone this repository. Install Git and Node.js 24.15.0, then run these commands in the repository directory.

```powershell
npm ci
npm run typecheck
npm test
npm run build
node node_modules/electron/install.js
npm run package:windows
```

Open **Chat With AI Heroes.exe** in the generated folder under `.tmp/desktop-build/`. Keep the executable and its sibling files together. Use the app's connection settings to add your own API keys. The included tests use fixtures and run without API keys.

This repository is a source snapshot of the Windows app with selected offline tests. [Third-party notices](docs/release/THIRD-PARTY-NOTICES.txt) accompany the dependencies.
