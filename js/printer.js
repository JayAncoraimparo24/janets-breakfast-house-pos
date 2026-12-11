'use strict';
/* Sends the receipt text to a Bluetooth thermal printer (ESC/POS). Receipts are made exactly as before; this only delivers them.
   Two ways: straight from the browser (Web Bluetooth, for Bluetooth LE printers) or through the free RawBT app on Android. */
const Printer = {
  /* Services that cheap Bluetooth LE receipt printers commonly use */
  SERVICES: ['000018f0-0000-1000-8000-00805f9b34fb', 'e7810a71-73ae-499d-8c15-faa9aef0c3f2', '49535343-fe7d-4ae5-8fa9-9fafd205e455',
    '0000ff00-0000-1000-8000-00805f9b34fb', '0000fee7-0000-1000-8000-00805f9b34fb', '0000ae30-0000-1000-8000-00805f9b34fb'],
  CHUNK: 100,
  DELAY: 40,
  link: null,

  /* Printers cannot print the peso sign or other symbols, so they become plain letters */
  ascii: text => String(text).replace(/₱/g, 'P').replace(/[^\n\x20-\x7e]/g, '?'),

  /* Reset the printer, the text, then a few empty lines so the paper can be torn off */
  bytes(text, feed = 4) {
    const body = [...Printer.ascii(text)].map(c => c.charCodeAt(0));
    return Uint8Array.from([0x1b, 0x40, ...body, ...Array(feed).fill(0x0a)]);
  },

  chunks(data, size = Printer.CHUNK) {
    const parts = [];
    for (let i = 0; i < data.length; i += size) parts.push(data.slice(i, i + size));
    return parts;
  },

  /* The RawBT app on Android opens this link and prints it */
  rawbtLink: data => 'rawbt:base64,' + btoa(String.fromCharCode(...data)),

  async connect() {
    if (!navigator.bluetooth) throw new Error('This browser cannot reach Bluetooth printers. Use Chrome on Android or a computer, or the RawBT button.');
    let device;
    try { device = await navigator.bluetooth.requestDevice({acceptAllDevices:true, optionalServices:Printer.SERVICES}); }
    catch (error) { throw new Error(error.name === 'NotFoundError' ? 'No printer was chosen.' : error.message); }
    const server = await device.gatt.connect();
    for (const service of await server.getPrimaryServices()) {
      for (const characteristic of await service.getCharacteristics()) {
        if (characteristic.properties.write || characteristic.properties.writeWithoutResponse) return {device, characteristic};
      }
    }
    throw new Error('This printer does not accept printing from the browser (it may be a classic Bluetooth printer). Use the RawBT button instead.');
  },

  async print(text) {
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    if (!Printer.link?.device.gatt.connected) Printer.link = await Printer.connect();
    const {characteristic} = Printer.link;
    for (const part of Printer.chunks(Printer.bytes(text))) {
      if (characteristic.properties.writeWithoutResponse) await characteristic.writeValueWithoutResponse(part);
      else await characteristic.writeValue(part);
      await wait(Printer.DELAY);
    }
  }
};
