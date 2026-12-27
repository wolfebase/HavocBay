# Private reports

Email **[tyler@wolfeup.com](mailto:tyler@wolfeup.com)** for security concerns, player reports and privacy requests. Include the time, browser, build if visible, what happened and the smallest safe reproduction. Keep personal data, cookies, tokens, save databases, request captures and private screenshots out of reports and public issues.

Test only with your own local data. Run the local server on loopback. Read changes to dependencies and workflows before executing them. Use a disposable environment for untrusted contributions.

## Guest sessions

Public play uses an HTTPS-only, HttpOnly guest cookie. The server stores a digest and ignores identity claims in game messages. The last safe checkpoint can become invalid if the map changes. Guest access belongs to one browser profile and cannot be recovered by entering a name. Use a separate profile on a shared computer.

The launch host, credentials, player data and deployment process are outside this repository. No contribution runs against the live game.

Further reading includes the OWASP guides on [managing sessions](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [WebSocket security](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html).
