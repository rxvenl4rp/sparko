# AI provider register

The maths engine (Stage 6) is provider-independent. A provider may only receive
requests for an age band once it is marked **approved** here, after a fresh check
of its current terms. Re-check every provider before launch and whenever its terms change.

Status values: `approved` · `candidate` (looks permitted, final checks pending) ·
`not-permitted` · `test-only`.

Last reviewed: 9 December 2026.

| Provider                      | Under 18                                            | 18+                                     | Status          |
| ----------------------------- | --------------------------------------------------- | --------------------------------------- | --------------- |
| Google Gemini API (AI Studio) | Not permitted                                       | Not permitted for this site (see below) | `not-permitted` |
| Google Vertex AI (Cloud)      | Not permitted                                       | Not permitted for this site (see below) | `not-permitted` |
| Anthropic API (Claude)        | Permitted with required safeguards                  | Permitted                               | `candidate`     |
| OpenAI API                    | Permitted with safeguards; extra rule for under-13s | Permitted                               | `candidate`     |
| Fake provider                 | n/a                                                 | n/a                                     | `test-only`     |

## Google

**Gemini API / Google AI Studio.** The current Gemini API Additional Terms
(ai.google.dev/gemini-api/terms) still have an Age Requirements section saying the
developer must be 18+ and that the Services must not be used in an API client
"directed towards or is likely to be accessed by individuals under the age of 18".
The restriction applies to the _service_, not to individual accounts. Because Maths
AI is built for school students, routing only adult accounts to Gemini would not
fix it: the site as a whole is likely to be accessed by under-18s. Google's own
developer forum has many unanswered education-app questions on this point and no
published education exception.

**Vertex AI (Google Cloud).** The current Google Cloud Service Specific Terms,
Generative AI Services section, "Age Restrictions", contain the same restriction
for Customer Applications likely to be accessed by under-18s.

**Gemini for Education / Workspace for Education.** Google does allow students of
all ages to use the _Gemini app_ through a school's Workspace for Education
account, with stricter under-18 content policies. That is a Google product the
school switches on for its own users. It is not an API that a third-party
platform like Maths AI can build on, so it doesn't help here.

**Conclusion:** no Google AI offering is currently available to Maths AI. The
only route would be written permission from Google (for example, a negotiated
agreement). If that is obtained, record it here and the Gemini adapter can be
written against the same engine interface.

## Anthropic (preferred candidate)

Anthropic's Usage Policy allows organisations to build products for minors,
provided they follow its "Guidelines for Organizations Serving Minors"
(support.claude.com, article 9307344, dated 16 March 2026). Requirements to build in:

- age verification / age assurance appropriate to the service;
- content moderation and filtering of what minors see;
- telling users clearly that they are talking to an AI system, not a person;
- following applicable child-safety and privacy law, and saying so publicly;
- using any child-safety system prompt or technical measures Anthropic provides;
- co-operating with Anthropic's periodic compliance audits.

Anthropic also offers dedicated K-12 terms (anthropic.com/legal/k12-terms) aimed at
schools. Before enabling: read the full guidelines and decide whether the standard
Commercial Terms or a separate agreement applies.

## OpenAI (second candidate)

OpenAI's "Under-18 API guidance" (developers.openai.com) asks developers serving
minors to add safeguards on top of its usage policies, and says children's
personal data under 13 (or under the local age of digital consent; 13 in the UK)
must not be processed without **zero data retention** enabled on the API account.
Some third-party summaries say 13–17s need a parent's permission under OpenAI's
terms; not yet confirmed against OpenAI's own documents. Check before enabling.

## Rules the engine will enforce (Stage 6)

- Each request carries the user's age band; the engine refuses to send it to a
  provider not `approved` for that band.
- `not-permitted` providers cannot be configured at all.
- No student names, emails or school details are sent to any provider. Only the
  maths question content and an opaque request ID.
