# Security policy

Tuckaway stores people's private links, screenshots and notes. Reports of security problems are welcome and taken seriously.

## Reporting a vulnerability

Report privately. Do not open a public issue for a security problem.

1. Open the repository's **Security** tab on GitHub.
2. Choose **Report a vulnerability**.
3. Describe the problem, how to reproduce it, and what an attacker could do with it.

You should get an acknowledgement within 7 days. Please allow time for a fix before you publish details.

## What is in scope

- One user reading, changing or deleting another user's items or files.
- Access to data without signing in.
- A capture token being used to read data.
- A saved link making the server fetch internal addresses.
- Saved content running code in the browser.
- Secrets exposed by the code or its build.

## What is out of scope

- Problems in a self-deployed copy caused by its own configuration, such as a leaked key.
- Vulnerabilities in the hosting providers themselves. Report those to the provider.
- Denial of service by sheer volume of traffic.

## How the project protects data

See [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) for the threats considered and the state of each measure, and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design.

## Supported versions

The project is before its first release. Fixes go to the `main` branch only.
