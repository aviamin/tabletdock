# Security

TabletDock can open apps and press keys on your PC, so access is limited on purpose.

## Who can do what

| | Your PC | A paired tablet | Anyone else on your Wi-Fi |
|---|---|---|---|
| See the desk, control music and volume | Yes | Yes | No |
| Open apps on your list, press your buttons | Yes | Yes | No |
| See or change what a button does | Yes | No | No |
| Set calendar links and custom news feeds | Yes | No | No |
| Pair or remove a tablet | Yes | No | No |
| Send a command to run | No | No | No |

- A pairing code works once and runs out after 10 minutes. Wrong guesses are limited.
- Only a hash of each tablet's token is saved.
- Other websites can't use it through a paired tablet's browser.
- It knows the name of the app in front, never window titles or what you type.

It uses plain `http`, so someone already on your Wi-Fi could read what the tablet shows. Use a network you trust, and never open its port to the internet.

## What leaves your PC

| Goes to | What | When |
|---|---|---|
| [LRCLIB](https://lrclib.net) | The song's artist, title, album and length | For lyrics |
| [Open-Meteo](https://open-meteo.com) | Your city | If you set one |
| `1.1.1.1` | A ping | For the ping graph |
| Your calendar link, news source and public GitHub page | A normal page request | If you turn them on |

There is no account, no tracking and no TabletDock server.

## Report a problem

Please don't open a public issue for a security problem. Use **Report a vulnerability** under this repository's [Security tab](https://github.com/aviamin/tabletdock/security).
