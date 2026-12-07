# PerfoMetrix website scan

Scan your deployed site with [PerfoMetrix](https://perfometrix.com) after every deploy or on every
pull request: performance (Google PageSpeed Insights), passive security checks, SEO and AI
readiness in one report.

- A job summary with the overall score, a score per section and the top issues.
- On pull requests, one comment that is updated on every run, with the score change and the issues
  that are new since the previous scan of the same address.
- Fails the step when the overall score is under `min-score`.

This action is a thin client: it calls the PerfoMetrix API with your token. Your code never leaves
GitHub; PerfoMetrix only loads the public address you give it, the same way a visitor would.

## Setup

1. Sign in on [perfometrix.com](https://perfometrix.com/account), verify your e-mail and create an
   API token under **API tokens**.
2. Add it to your repository as the secret `PERFOMETRIX_TOKEN` (Settings → Secrets and variables →
   Actions).
3. Add a workflow:

```yaml
name: perfometrix
on:
  deployment_status:
permissions:
  contents: read
  pull-requests: write
jobs:
  scan:
    if: github.event.deployment_status.state == 'success'
    runs-on: ubuntu-latest
    steps:
      - uses: perfometrix/scan-action@v1
        with:
          url: ${{ github.event.deployment_status.environment_url }}
          token: ${{ secrets.PERFOMETRIX_TOKEN }}
          min-score: 80
```

Scanning a fixed address on every pull request:

```yaml
on: pull_request
jobs:
  scan:
    runs-on: ubuntu-latest
    permissions:
      pull-requests: write
    steps:
      - uses: perfometrix/scan-action@v1
        with:
          url: https://staging.example.com
          token: ${{ secrets.PERFOMETRIX_TOKEN }}
          min-score: 70
```

## Inputs

| Input | Default | |
| --- | --- | --- |
| `url` | (required) | Address to scan. Must be public: `localhost` and private addresses are refused. |
| `token` | (required) | Your PerfoMetrix API token. |
| `min-score` | empty | Fail when the overall score is under this number. Empty: never fail on the score. |
| `comment` | `true` | Comment on pull requests (needs `pull-requests: write`). |
| `github-token` | `github.token` | Token for the pull request comment. |
| `timeout` | `300` | Seconds to wait for the scan. |
| `fail-on-error` | `true` | Fail when the scan can't run (daily quota used up, site unreachable). `false` makes it a warning. |

## Outputs

`score` (0–100), `grade` (A–F), `report-url`, `scan-id`.

## Good to know

- Every run counts against your account's daily scan quota, like a scan from the website.
- The same address scanned again within a few minutes returns that recent report instead of a new
  scan; the summary says so.
- A site can be scanned only a limited number of times per hour across all users.
- Reports are unlisted: only people with the link can open them.
- API terms: [perfometrix.com/terms](https://perfometrix.com/terms). Developer docs:
  [perfometrix.com/developers](https://perfometrix.com/developers).

## License

MIT for this action's code. The PerfoMetrix service and its API are provided under the PerfoMetrix
terms.

