# homebridge-uber-eats-arrival

A HomeKit switch that turns on when your Uber Eats courier is arriving. Unofficial: it uses the
endpoint behind ubereats.com, which Uber can change or block at any time.

## Install (Homebridge in Docker)
1. Copy `homebridge-uber-eats-arrival-1.0.0.tgz` into your Homebridge volume (the folder holding `config.json`).
2. In the Homebridge UI, open Terminal and run:
   `npm --prefix /var/lib/homebridge install /var/lib/homebridge/homebridge-uber-eats-arrival-1.0.0.tgz`
3. Restart Homebridge.

## Cookies
On a computer, sign in at ubereats.com, open developer tools, then Application (or Storage) >
Cookies > `https://www.ubereats.com`. Copy the values of `sid` and `uev2.id.session` into the
plugin settings. They give access to your Uber account: do not share them. They are stored in
`config.json` and `uber-eats-arrival.json`, so your Homebridge backups contain them too.

## When the switch turns on
Once per order, when either:
- the status wording matches an arrival phrase, or
- the courier is within the trigger distance and order progress is at least 3.

With debug logging on, each change of progress, distance and status is logged. Use a real order
to tune the distance and phrases. A courier delivering to a neighbour first can trigger it early.

Protocol details were learned from the MIT-licensed `alfredolvera/simple-uber-eats` and
`zodyking/uber-eats-order-tracker` projects.
