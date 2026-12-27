'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fetchOrders, arrivalReason, AuthError, DEFAULT_PHRASES } = require('./uber');

const PLUGIN = 'homebridge-uber-eats-arrival';
const PLATFORM = 'UberEatsArrival';

class UberEatsArrival {
  constructor(log, config, api, fetchImpl) {
    this.log = log;
    this.config = config || {};
    this.api = api;
    this.fetchImpl = fetchImpl;
    this.accessory = null;
    this.failures = 0;
    this.lastLine = new Map();
    api.on('didFinishLaunching', () => this.start());
    api.on('shutdown', () => { this.stopped = true; clearTimeout(this.pollTimer); clearTimeout(this.offTimer); });
  }

  configureAccessory(accessory) {
    this.accessory = accessory;
  }

  start() {
    const { sid, sessionId } = this.config;
    if (!sid || !sessionId) {
      this.log.error('Not configured: add both cookies in the plugin settings.');
      return;
    }
    const { Service, Characteristic } = this.api.hap;
    const name = this.config.name || 'Uber Eats Arriving';

    if (!this.accessory) {
      this.accessory = new this.api.platformAccessory(name, this.api.hap.uuid.generate(PLUGIN));
      this.api.registerPlatformAccessories(PLUGIN, PLATFORM, [this.accessory]);
    }
    this.switch = this.accessory.getService(Service.Switch) || this.accessory.addService(Service.Switch, name);
    this.on = false;
    this.switch.updateCharacteristic(Characteristic.On, false);
    this.switch.getCharacteristic(Characteristic.On)
      .onGet(() => this.on)
      .onSet((value) => this.setSwitch(Boolean(value), false));

    this.loadCookies(sid.trim(), sessionId.trim());
    this.poll();
  }

  // Rotated cookies are saved so a restart does not fall back to stale ones.
  // Pasting new cookies into the settings replaces the saved copy.
  loadCookies(sid, sessionId) {
    this.cookieFile = path.join(this.api.user.storagePath(), 'uber-eats-arrival.json');
    this.source = crypto.createHash('sha256').update(`${sid}\n${sessionId}`).digest('hex');
    this.cookies = { sid, 'uev2.id.session': sessionId };
    try {
      const saved = JSON.parse(fs.readFileSync(this.cookieFile, 'utf8'));
      if (saved.source === this.source) Object.assign(this.cookies, saved.cookies);
    } catch { /* nothing saved yet */ }
  }

  saveCookies() {
    const content = JSON.stringify({ source: this.source, cookies: this.cookies });
    if (content === this.saved) return;
    try {
      fs.writeFileSync(this.cookieFile, content, { mode: 0o600 });
      this.saved = content;
    } catch (error) {
      this.log.warn(`Could not save cookies: ${error.message}`);
    }
  }

  setSwitch(value, notify = true) {
    clearTimeout(this.offTimer);
    this.on = value;
    if (notify) this.switch.updateCharacteristic(this.api.hap.Characteristic.On, value);
    if (value) this.offTimer = setTimeout(() => this.setSwitch(false), (this.config.onSeconds || 60) * 1000);
  }

  async poll() {
    let seconds = Math.max(30, this.config.idlePollSeconds || 60);
    try {
      const orders = await fetchOrders(this.cookies, this.config.timezone || 'Europe/London', this.fetchImpl);
      if (this.failures) this.log.info('Connection to Uber Eats restored.');
      this.failures = 0;
      this.saveCookies();
      if (orders.length) seconds = Math.max(15, this.config.activePollSeconds || 20);
      this.handle(orders);
    } catch (error) {
      this.failures += 1;
      // Back off, up to 15 minutes, so a dead session is not hammered.
      seconds = Math.min(900, seconds * 2 ** Math.min(this.failures - 1, 4));
      if (this.failures === 1 || this.failures % 10 === 0) {
        this.log.warn(error instanceof AuthError
          ? `Uber rejected the session (${error.message}). Paste fresh cookies into the plugin settings.`
          : `Could not check orders: ${error.message}`);
      }
    }
    if (!this.stopped) this.pollTimer = setTimeout(() => this.poll(), seconds * 1000);
  }

  handle(orders) {
    const options = {
      radiusMetres: this.config.radiusMetres ?? 200,
      phrases: this.config.arrivalPhrases?.filter(Boolean).length
        ? this.config.arrivalPhrases.filter(Boolean) : DEFAULT_PHRASES,
    };
    // Orders already announced are kept on the accessory, which survives restarts.
    const done = this.accessory.context.done || [];
    for (const order of orders) {
      if (this.config.debug !== false) {
        const line = `progress=${order.progress} distance=${order.distance ?? '?'}m status="${order.text}"`;
        if (this.lastLine.get(order.id) !== line) this.log.info(`Order ${order.id.slice(0, 8)}: ${line}`);
        this.lastLine.set(order.id, line);
      }
      const reason = !done.includes(order.id) && arrivalReason(order, options);
      if (reason) {
        this.log.info(`Courier arriving (${reason}).`);
        done.push(order.id);
        this.accessory.context.done = done.slice(-20);
        this.api.updatePlatformAccessories([this.accessory]);
        this.setSwitch(true);
      }
    }
  }
}

module.exports = (api) => api.registerPlatform(PLATFORM, UberEatsArrival);
module.exports.Platform = UberEatsArrival;
