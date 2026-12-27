# Private reports

Email **[tyler@wolfeup.com](mailto:tyler@wolfeup.com)** for security concerns, player reports and privacy requests. Include the time, browser, build if visible, what happened and the smallest safe reproduction. Keep personal data, cookies, tokens, save databases, request captures and private screenshots out of reports and public issues.

Test only with your own local data. Run the local server on loopback. Read changes to dependencies and workflows before executing them. Use a disposable environment for untrusted contributions.

## Sessions and recovery

Public play uses an HTTPS-only, HttpOnly guest cookie. The server stores a digest and ignores identity claims in game messages. The last safe checkpoint can become invalid if the map changes. Guest access belongs to one browser profile and cannot be recovered by entering a name. Use a separate profile on a shared computer. To keep a player across devices, set up a username and unique password before clearing cookies. Save the single-use recovery code separately in a safe place. Never send a password or recovery code to anyone. Moving to another device replaces the previous active session.

Automatic chat filters can miss abuse and may flag harmless text. Use mute, block and report in the game. Contact the report address for privacy requests or serious concerns. Keep public issues free of personal details.

## Contributions

Use an isolated clone for contributor tools. Review the packet before supplying it to a model. A CLI may pass data to an external provider using the contributor's own account. The optional loopback adapter sends only the selected packet and model request settings to a local listener. The game host receives no provider credentials or model prompts.

The launch host, credentials, player data and deployment process are outside this repository. No contribution runs against the live game.

Further reading includes the OWASP guides on [managing sessions](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) and [WebSocket security](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html).
