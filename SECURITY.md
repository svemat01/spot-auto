# Security policy

Do not include Spotify refresh tokens, management tokens, or webhook secrets in issues. Report security problems privately to the repository owner. Credentials belong in a protected systemd credential or a mode-0600 file outside this repository.

## Code scanning

Enable GitHub CodeQL **default setup** for this repository from **Security → Code scanning →
CodeQL analysis**. Select JavaScript/TypeScript and the default `push` and pull-request
triggers. Default setup keeps the analysis maintained by GitHub; this repository intentionally
does not carry a custom CodeQL workflow. Review alerts before merging and avoid granting any
additional workflow permissions solely for CodeQL.
