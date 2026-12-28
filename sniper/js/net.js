// Two phones, one direct link (WebRTC), with no server or outside service of any kind: each phone shows a QR code that the
// other one scans, and from then on they talk straight to each other over the Wi-Fi or hotspot they share.
// The link carries small messages that always arrive, in order (send), and quick ones that may get lost (blast).

export const canLink = () => typeof RTCPeerConnection === 'function';

export class Link {
  // on: { open(), message(data), close(why) }
  constructor(on) {
    this.on = on; this.alive = true; this.ready = false; this.heard = 0; this.sent = 0;
  }

  // ---------------------------------------------------------- the connection itself
  connect() {
    const pc = this.pc = new RTCPeerConnection();
    // both ends open the same two channels, so neither has to wait to be told about them
    this.sure = pc.createDataChannel('game', { negotiated: true, id: 1 });
    this.fast = pc.createDataChannel('state', { negotiated: true, id: 2, ordered: false, maxRetransmits: 0 });
    for (const ch of [this.sure, this.fast]) {
      ch.binaryType = 'arraybuffer';
      ch.onopen = () => { if (this.sure.readyState === 'open' && this.fast.readyState === 'open') this.opened(); };
      ch.onmessage = e => { this.heard = performance.now(); if (e.data === '.') return; if (this.alive) this.on.message(typeof e.data === 'string' ? JSON.parse(e.data) : e.data); };
      ch.onclose = () => this.end('left');
    }
    pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') this.end(this.ready ? 'lost' : 'blocked'); };
    return pc;
  }
  opened() {
    if (this.ready || !this.alive) return;
    this.ready = true; this.heard = performance.now();
    clearTimeout(this.giveUp);
    this.beat = setInterval(() => { if (performance.now() - this.sent > 900) this.raw('.'); }, 1000);   // still here
    this.on.open();
  }
  raw(data) { this.sent = performance.now(); if (this.sure?.readyState === 'open') try { this.sure.send(data); } catch (e) { /* closing */ } }
  send(message) { this.raw(JSON.stringify(message)); }
  blast(buffer) { if (this.fast?.readyState === 'open' && this.fast.bufferedAmount < 65536) try { this.fast.send(buffer); this.sent = performance.now(); } catch (e) { /* closing */ } }
  // seconds since the other phone was last heard
  get quiet() { return this.ready ? (performance.now() - this.heard) / 1000 : 0; }

  end(why) { if (!this.alive) return; this.close(); this.on.close(why); }
  close() {
    this.alive = false; clearInterval(this.beat); clearTimeout(this.giveUp);
    if (this.pc) { this.pc.onconnectionstatechange = null; for (const ch of [this.sure, this.fast]) ch.onclose = null; try { this.pc.close(); } catch (e) { /* closed */ } }
  }

  wake() { if (this.ready) this.heard = performance.now(); }   // it was this phone that slept

  // ---------------------------------------------------------- finding each other, with QR codes
  // First phone: the text of the code to show. Then hears the other phone's code with accept().
  async offerCode() {
    const pc = this.connect();
    await pc.setLocalDescription(await pc.createOffer());
    return this.pack('A');
  }
  // Second phone: reads the first one's code and gives the text to show back.
  async answerCode(text) {
    const sdp = unpack(text, 'A');
    if (!sdp) return null;
    const pc = this.connect();
    await pc.setRemoteDescription({ type: 'offer', sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    return this.pack('B');
  }
  async accept(text) {
    const sdp = unpack(text, 'B');
    if (!sdp || this.pc.signalingState !== 'have-local-offer') return false;
    this.giveUp = setTimeout(() => this.end('blocked'), 20000);
    await this.pc.setRemoteDescription({ type: 'answer', sdp });
    return true;
  }
  // Only what differs from phone to phone goes into the code, so it stays small and quick to scan.
  async pack(side) {
    const pc = this.pc;
    if (pc.iceGatheringState !== 'complete') await new Promise(done => { const t = setTimeout(done, 2500); pc.addEventListener('icegatheringstatechange', () => { if (pc.iceGatheringState === 'complete') { clearTimeout(t); done(); } }); });
    const s = pc.localDescription.sdp, get = k => (s.match(new RegExp(`a=${k}:(.*)`)) || [])[1]?.trim();
    const print = btoa(String.fromCharCode(...get('fingerprint').split(' ')[1].split(':').map(h => parseInt(h, 16))));
    // Wi-Fi and hotspot addresses first: a phone that also has a mobile connection knows a few that are no use here.
    const near = a => /\.local$|^192\.168\.|^172\.20\.10\./.test(a) ? 0 : /^10\.|^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 1 : /^f[cd]/i.test(a) ? 2 : 3;
    const places = [...s.matchAll(/a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ host/gi)].sort((a, b) => near(a[1]) - near(b[1])).map(m => m[1] + ':' + m[2]).slice(0, 6);
    if (!places.length) throw new Error('wifi');   // no network to meet on
    return ['DEADEYE' + side, get('ice-ufrag'), get('ice-pwd'), print, get('mid'), places.join(',')].join('|');
  }
}

function unpack(text, side) {
  const [tag, user, pwd, print, mid, places] = String(text).split('|');
  if (tag !== 'DEADEYE' + side || !places) return null;
  const hex = Array.from(atob(print), c => c.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()).join(':');
  return ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', `a=group:BUNDLE ${mid}`, 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
    `a=ice-ufrag:${user}`, `a=ice-pwd:${pwd}`, `a=fingerprint:sha-256 ${hex}`, `a=setup:${side === 'A' ? 'actpass' : 'active'}`, `a=mid:${mid}`, 'a=sctp-port:5000', 'a=max-message-size:262144',
    ...places.split(',').map((p, i) => { const k = p.lastIndexOf(':'); return `a=candidate:${i + 1} 1 udp ${2113937151 - i} ${p.slice(0, k)} ${p.slice(k + 1)} typ host`; }), 'a=end-of-candidates', ''].join('\r\n');
}
