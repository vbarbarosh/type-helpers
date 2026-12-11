# Security audit of `@vbarbarosh/type-helpers`

**11 December 2026** · [v0.4.1](https://github.com/vbarbarosh/type-helpers/tree/v0.4.1) · `af9f015a8e08c009c00a356d02723ae9a2af7dce`

## Decision

**Protect the path from a Git tag to npm before the next release.** GitHub reported
no protection on `main` and no repository rulesets. The publish job accepts a
version tag without establishing that its commit passed review on `main`.
The only named deployment environment in the workflow applies to Pages, after
npm publication.

**The published 0.4.1 package matched the reviewed source.** I verified its
registry signature and provenance. I found no evidence of a tampered release,
an embedded credential, or a direct path from plain JSON to arbitrary code
execution in the library. The main availability concern for consumers is the
amount of synchronous work a conversion can request.

| ID | Priority | Finding | First action |
|---|---|---|---|
| R1 | High | Release tags can select unreviewed code | Restrict tags and require release approval |
| R2 | Medium | Tests, mutable tools and the docs build share the npm job's identity | Isolate publishing and lock the tools |
| R3 | Medium | The release check misses files that npm will ship | Verify and publish one exact archive |
| D1 | Medium | The depth limit leaves collection work and padding unbounded | Set input and conversion budgets |
| D2 | Low | Union errors include unrestricted input | Use bounded, structured errors |
| D3 | Low | Mutable defaults can be shared across requests | Create fresh values or enforce immutability |
| D4 | Low | Inherited values can fill array holes and schema settings | Extend own-property checks |

Priorities combine impact and required access. High covers the integrity of
future releases and requires repository privileges here. Medium covers a
missing safeguard with a concrete failure mode. Low depends on additional
caller behavior or unusual inputs. I did not assign CVSS scores.

## Scope and assumptions

I reviewed the shipped CommonJS modules, tests, demo, README and supporting
notes, static cover HTML, package manifest and lockfile, both shell scripts,
Dependabot, and both GitHub Actions workflows. I checked reachable Git history,
public repository controls, CI results and the npm artifact.

The model follows [the README's request example](../README.md#-motivation).
An application controls `expr`, `types`, hooks, bounds and defaults. Users can
supply plain JSON or query values as `input`. Live JavaScript objects, schemas
provided by customers and release credentials cross different trust boundaries.
There is no server, database, authentication layer or HTML renderer in the
package. Application authorization and output encoding remain with consumers.

## Release integrity

### R1 · High · Release tags can select unreviewed code

[`npm-publish.yml` lines 12–45](../.github/workflows/npm-publish.yml) run on
`v*` tag pushes. The version comparison checks two values from the release
itself. No step verifies that the tagged commit belongs to reviewed `main` or
waits for its separate CI run. The `github-pages` environment at lines 49–64
protects only the later documentation job.

On the audit date the [main branch record](https://api.github.com/repos/vbarbarosh/type-helpers/branches/main)
returned `protected: false` with required checks off. The
[ruleset list including parent rules](https://api.github.com/repos/vbarbarosh/type-helpers/rulesets?includes_parents=true)
was empty. These are point-in-time observations. A principal able to push a
release tag could initiate publication of code outside the expected review
path, subject to npm's current trust settings. A fork pull request alone
does not trigger this workflow.

The [release script at lines 22–46](../bin/release) checks for a clean tree before
testing, then stages everything, creates a lightweight tag and pushes
[all local tags](https://git-scm.com/docs/git-push).
It checks neither the branch nor its synchronization with the remote. This
also makes an accidental release possible.

**Fix.** Require review and CI on `main`. Restrict creation, updates and deletion
of release tags to the release process using [GitHub rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets).
Tag the reviewed version commit after merge. Stage only intended version files
and push one explicit tag. Check the commit against protected `main` before
publishing. Require approval in a dedicated npm environment and bind that
environment in [npm Trusted Publishing](https://docs.npmjs.com/trusted-publishers/).
Review whether token-based publishing can be disabled. Keep the approval
control outside the tagged code. Adapt `bin/release` to prepare a version
change for review before creating any tag.

**Verify.** In a non-publishing rehearsal, a non-release identity cannot create
or move release tags. An off-branch commit, a mismatched version and a missing
approval must each stop the release. A valid release selects exactly one tag.

### R2 · Medium · The npm job grants identity access too broadly

[`npm-publish.yml` lines 19–47](../.github/workflows/npm-publish.yml) grant
`id-token: write` to the entire job, including npm installation, tests, Jekyll
and artifact upload. The permission allows a job to request an
[OIDC token](https://docs.github.com/en/actions/reference/security/oidc).
The external provider decides which operations that identity may perform.
The Pages job also needs OIDC and shares the workflow filename.

Both this workflow and [CI lines 26–44](../.github/workflows/node.js.yml)
install `npm@latest`. All nine direct action references use movable major tags.
The [Jekyll action used for 0.4.1](https://github.com/actions/jekyll-build-pages/blob/44a6e6beabd48582f863aeeb6cb2151cc1716697/action.yml)
also selects its container by tag. A changed upstream tool can therefore run
in the publication context without a project diff. The empty npm dependency
tree does not cover these tools.

**Fix.** Run checks, packing and docs builds in jobs without OIDC. Use a
minimal approved npm job to verify and publish the archive from R3. Keep
Pages deployment separate from the npm identity. Remove the explicit npm
cache from the publisher and [disable automatic caching](https://github.com/actions/setup-node#caching-global-packages-data).
Lock action dependencies or pin reviewed full commit SHAs, select an exact
compatible npm version and review updates regularly. [GitHub's secure use
guide](https://docs.github.com/en/actions/reference/security/secure-use) covers
workflow dependency locking and least privilege.

**Verify.** Review effective job permissions and the npm publisher environment
together. Only the approved npm job should meet npm's trust conditions.
The job should execute no project tests, documentation tools or lifecycle hooks.

### R3 · Medium · The release check misses files that npm will ship

[`npm-publish.yml` lines 40–45](../.github/workflows/npm-publish.yml) run
`git diff --exit-code` before tests and Jekyll. That command misses untracked
files and staged-only changes. Publication later packs the workspace.
[`package.json` lines 8–12](../package.json) include the `src` directory with
a test-file exclusion.

In a disposable clone, I added one harmless untracked text file under `src/`.
The Git check passed. `npm pack --dry-run --ignore-scripts --json` listed the
extra file, increasing the count from 24 to 25. A generated file could
therefore ship unintentionally. **No extra file was present in 0.4.1.**

**Fix and verify.** Pack once from a clean checkout of the approved commit.
Compare the archive's paths, file types and bytes against the approved tracked
files. Transfer the archive and verify its digest in the isolated publisher,
then [publish that tarball](https://docs.npmjs.com/cli/v11/commands/npm-publish/)
without repacking the working directory. Test that an extra file, a changed
tracked file and a digest mismatch all stop publication.

## Runtime behavior

### D1 · Medium · The depth limit leaves collection work and padding unbounded

[`src/make.js` lines 82–129 and 220–238](../src/make.js) cap active calls at
256. Each completed sibling frees a slot. `array` converts every position,
including holes, and pads up to the schema's `min`. `tags` scans every
supplied item even when the result is small. A nested array with minimum
lengths of three and two produced six integers from an empty array in a local
check. A five-item input with `min: 1` retained all five.

For a fixed schema, users can control array width. The schema author controls
padding. A service accepting large inputs or configurable minima can spend
substantial CPU and memory on one synchronous call, [delaying other
requests](https://nodejs.org/learn/asynchronous-work/dont-block-the-event-loop).
Sparse arrays require a JavaScript source beyond ordinary JSON. No service
outage was tested or inferred.

**Fix.** Limit request bytes, string lengths and array sizes before conversion.
Bound minima at schema creation. For a library-level limit, charge input
visits and generated defaults against one per-call budget across nested
conversions. Check lengths before allocating. Count alias expansion separately
if supporting configurable registries. Lines 311–321 detect cycles but follow
distinct aliases via `make_impl` outside the depth counter. See
[OWASP input validation guidance](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html).

**Verify.** Exercise the limit and one item beyond it, including nested
padding, a sparse list and discarded tags. Excess work should stop with a
predictable error, and the next independent call should succeed.

### D2 · Low · Union errors include unrestricted input

When neither the discriminator nor the fallback resolves,
[`src/make.js` lines 155–167](../src/make.js) interpolate the value into
`Error.message`. [`safe_str` lines 7–8](../src/safe_str.js) preserve strings
verbatim. A short two-line label produced a two-line message. The package
does no logging itself. A caller forwarding the message to line-oriented
logs can create misleading entries or store sensitive input. Message size
also grows with the label.

**Fix and verify.** Provide a stable error code and a short public message.
Keep raw input out of the message. If diagnostics require a preview, bound
and encode it in a structured field. Update the [message assertions at lines
376–390](../src/make.test.js) to check length, line breaks, control characters
and omission of sensitive values. Follow [OWASP logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

### D3 · Low · Mutable defaults can be shared across requests

[`src/make.js` lines 15–27 and 73–79](../src/make.js) return `any.default`,
`const.value` and explicit `enum.default` directly. For each, two independent
calls with the same schema returned the same object by identity. If a server
reuses a schema and a caller modifies the result, a subsequent request can
observe the change. This requires both reuse and mutation.

**Fix and verify.** Document reference ownership. Prefer an `array` or `obj`
expression that constructs fresh values, or a trusted factory for mutable
defaults. Freeze intentionally shared constants, including nested data.
Test that changing one result leaves the next result and the schema unchanged
where isolation is required.

### D4 · Low · Inherited values can fill array holes and schema settings

[`src/make.js` lines 88–90, 108–109 and 118–128](../src/make.js) use array
iteration, indexed reads and `forEach`. In a local check with a custom
prototype on one sparse array, `array`, `tuple` and `tags` all consumed an
inherited number at index zero. The [sparse-array test](../src/make.test.js)
at lines 307–313 covers ordinary holes only. Schema reads also accept inherited
settings, including `min` at line 34 and `nullable` at line 255.

This requires a nonstandard prototype or pollution elsewhere in the process.
I found no write to a shared prototype in the library. The check changed no
global prototypes.

**Fix and verify.** If the contract requires own data only, use own-index
checks for arrays and tuples, skip absent tag indices and read only explicit
schema settings. Test isolated custom prototypes alongside normal, sparse and
frozen arrays. Document compatibility choices for inherited settings.

## Guidance for consumers

The following behaviors are intentional or dependent on the caller. The
library normalizes input. A successful conversion provides no evidence of
authorization, original type or field validity.

| Boundary | Observed behavior | Guidance |
|---|---|---|
| Flags and IDs | [`safe_bool`](../src/safe_bool.js) converts both `'false'` and `'0'` to true. [`safe_int`](../src/safe_int.js) accepts whitespace, hex and exponents, truncates fractions and trusts supplied bounds. [`is_int_gt`](../src/is_int_gt.js) accepts integers beyond the safe range. | Parse an explicit boolean vocabulary. Check ID syntax and safe range before conversion. Derive privileges from trusted state. |
| Option selection | [`make.js` lines 61–79, 155–166 and 203–211](../src/make.js) use property-key coercion for object transforms and union selection. A one-item array matched its string label. A missing discriminator matched a literal `"undefined"` option. An explicit enum fallback can fall outside the options. | Check presence, primitive type and membership before dispatch. Validate fallbacks at startup. Use a restrictive fallback where one is appropriate. |
| Field filtering | `obj` projects declared own fields. [`safe_obj`](../src/safe_obj.js), `raw`, `any` and the default array element type preserve references. A union using `raw` preserved an extra input field. | Define explicit nested fields before persistence. Treat strings as unescaped data. Avoid merging arbitrary keys into sensitive objects. [MDN explains the downstream merge risk](https://developer.mozilla.org/en-US/docs/Web/Security/Attacks/Prototype_pollution). |
| Executable objects | [`make.js` lines 174–186, 291–298 and 332–349](../src/make.js) can read getters or call application hooks. `nullable` can skip hooks. Some schema errors surface only when data reaches a branch. | Keep schemas and callbacks under application control. Use plain data, exercise every branch at startup or in tests, and handle conversion errors at the request boundary. Keep mandatory policy checks outside hooks. |

## Verification record

| Check | Result on 11 December 2026 |
|---|---|
| Local suite | Node 26.14.0 and npm 11.21.3. `npm test` passed 2,107 of 2,107 with zero skips. The same tests passed with `node --disable-proto=throw --test 'src/*.test.js'`. Reported line, branch and function coverage was 100% on the 20 measured modules. Tests and the shipped fixture are excluded from coverage. |
| Regression controls | [`make.test.js`](../src/make.test.js) covers depth recovery and fresh processes (36–94), own object properties (344–362), and union option ownership, discriminator integrity and special keys (379–494). The earlier [November findings](audit-2026-11-09.md) on depth, shorthand hooks and discriminator overwrite have regression coverage. |
| Dependencies and advisories | `npm ls --all` was empty. `npm audit --json` reported zero vulnerabilities. The [lockfile](../package-lock.json) has only the root. [OSV](https://osv.dev/) returned no matches for the scoped npm name or the six direct action names in the GitHub Actions ecosystem. These checks do not inspect bundled tools or container contents. |
| Package integrity | The archive from `npm pack --ignore-scripts --json` and the [registry tarball](https://registry.npmjs.org/@vbarbarosh/type-helpers/-/type-helpers-0.4.1.tgz) were byte-identical. All 24 regular files matched Git, including 21 JavaScript files, README, LICENSE and the manifest. No install hooks, tests, notes or workflows shipped. |
| Provenance | In an isolated consumer project installed with scripts disabled, `npm audit signatures` verified one registry signature and one attestation. The [provenance](https://registry.npmjs.org/-/npm/v1/attestations/@vbarbarosh%2ftype-helpers@0.4.1) named the audited commit, tag, workflow and release run. Its SHA-512 matched the archive. |
| Repository hygiene | `git fsck --strict --no-dangling` and `bash -n` for each script passed. A local pattern scan of 496 unique blobs and 203 commits reachable from all local refs found no recognized private keys, provider tokens, credential URLs, bearer credentials or secret assignments. Pattern matching can miss secrets. |
| Automation | [CI](https://github.com/vbarbarosh/type-helpers/actions/runs/44322150253) passed on Node 22 and 24. The [release run](https://github.com/vbarbarosh/type-helpers/actions/runs/44322157030) recorded successful publication and failed `deploy-docs` jobs. A failed overall run does not imply an unpublished version. |
| Existing safeguards | [Pull request CI](../.github/workflows/node.js.yml) uses `pull_request` with read-only contents and Pages permissions. [Dependabot](../.github/dependabot.yml) checks npm and GitHub Actions monthly. The release workflow uses short-lived identity tokens and contains no static npm token. |

**Verified archive integrity** (`@vbarbarosh/type-helpers@0.4.1`)

```text
sha512-fXcG6qztBiu5oTgJB8o5H9N4h+bbs0AG4JlwEr9J1JM0phc1XTik5PsaVOZHOGuG2sDgFAVCG154o/B7V1Q85Q==
```

**Documentation exposure.** The Jekyll action defaults to the repository root.
Keep reports and working notes suitable for public distribution, or build from
an explicit documentation directory. Verify the Pages artifact contents and
retry documentation independently of publishing. The failed deployment does
not establish which files the live site serves. Add a `SECURITY.md` with a
private reporting route and supported versions.

**Limits.** This review did not inspect private npm settings, account MFA,
repository administrator exceptions, consumers or production traffic. It
did not attempt publication, deploy Pages, run destructive load tests, or
change source code or settings. Test coverage and advisory results cannot
establish the absence of security defects.
