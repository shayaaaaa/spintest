// Two phones, one link. Game traffic goes straight from phone to phone (WebRTC); only finding each other differs:
//  - online: a short room code, exchanged through the free public PeerJS pairing service
//  - same room: each phone shows a QR code the other one scans, with no internet at all
// The link carries small messages that always arrive, in order (send), and quick ones that may get lost (blast).

export const NET = {
  server: 'wss://0.peerjs.com/',      // speaks the PeerServer protocol, so any PeerServer can take its place
  room: 'deadeye-outpost-1-',         // change the number when old and new versions must not meet
  ice: [{ urls: 'stun:stun.l.google.com:19302' },
    { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' }],   // PeerJS's own defaults
};
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';   // nothing that looks like something else
export const CODE_LEN = 5;
const word = n => Array.from(crypto.getRandomValues(new Uint8Array(n)), v => LETTERS[v % LETTERS.length]).join('');
export const newCode = () => word(CODE_LEN);
export const cleanCode = s => s.toUpperCase().replace(/O/g, '').replace(/[^A-Z0-9]/g, '').split('').filter(c => LETTERS.includes(c)).join('').slice(0, CODE_LEN);
export const canLink = () => typeof RTCPeerConnection === 'function';

export class Link {
  // on: { open(), message(data), close(why) }
  constructor(on) {
    this.on = on; this.alive = true; this.ready = false; this.heard = 0; this.sent = 0; this.early = [];
  }

  // ---------------------------------------------------------- the connection itself
  connect(iceServers) {
    const pc = this.pc = new RTCPeerConnection({ iceServers });
    // both ends open the same two channels, so neither has to wait to be told about them
    this.sure = pc.createDataChannel('game', { negotiated: true, id: 1 });
    this.fast = pc.createDataChannel('state', { negotiated: true, id: 2, ordered: false, maxRetransmits: 0 });
    for (const ch of [this.sure, this.fast]) {
      ch.binaryType = 'arraybuffer';
      ch.onopen = () => { if (this.pc === pc && this.sure.readyState === 'open' && this.fast.readyState === 'open') this.opened(); };
      ch.onmessage = e => { this.heard = performance.now(); if (e.data === '.') return; if (this.alive) this.on.message(typeof e.data === 'string' ? JSON.parse(e.data) : e.data); };
      ch.onclose = () => { if (this.pc === pc) this.fail('left'); };
    }
    pc.onconnectionstatechange = () => { if (this.pc === pc && pc.connectionState === 'failed') this.fail(this.ready ? 'lost' : 'blocked'); };
    return pc;
  }
  opened() {
    if (this.ready || !this.alive) return;
    this.ready = true; this.heard = performance.now();
    clearTimeout(this.giveUp); this.hangUp();
    this.beat = setInterval(() => { if (performance.now() - this.sent > 900) this.raw('.'); }, 1000);   // still here
    this.on.open();
  }
  raw(data) { this.sent = performance.now(); if (this.sure?.readyState === 'open') try { this.sure.send(data); } catch (e) { /* closing */ } }
  send(message) { this.raw(JSON.stringify(message)); }
  blast(buffer) { if (this.fast?.readyState === 'open' && this.fast.bufferedAmount < 65536) try { this.fast.send(buffer); this.sent = performance.now(); } catch (e) { /* closing */ } }
  // seconds since the other phone was last heard
  get quiet() { return this.ready ? (performance.now() - this.heard) / 1000 : 0; }

  // a friend who could not get through leaves the room open for another try
  fail(why) { if (this.again && !this.ready) this.drop(); else this.end(why); }
  drop() { const pc = this.pc; this.pc = null; this.other = null; this.early = []; pc?.close(); }
  end(why) { if (!this.alive) return; this.close(); this.on.close(why); }
  close() {
    this.alive = false; clearInterval(this.beat); clearTimeout(this.giveUp); this.hangUp();
    if (this.pc) { this.pc.onconnectionstatechange = null; for (const ch of [this.sure, this.fast]) ch.onclose = null; try { this.pc.close(); } catch (e) { /* closed */ } }
  }

  // ---------------------------------------------------------- online, with a room code
  // Wait under this code for a friend. `waiting` is called once the room is open. The room comes back by itself when the
  // phone was away for a moment, for instance to send the code in a message.
  host(code, waiting, tries = 0) {
    this.again = () => this.host(code, waiting, tries + 1);
    this.dial(NET.room + code, m => {
      if (m.type === 'OPEN') { tries = 0; waiting(); }
      else if (m.type === 'ID-TAKEN') this.end('taken');
      else if (m.type === 'OFFER') { if (this.pc && this.other === m.src) return; this.drop(); this.answer(m); }
      else this.candidate(m);
    }, () => { if (tries > 12) this.end('offline'); else setTimeout(() => this.wake(), 700 + 300 * tries); });
  }
  // open the room again if its line is gone; called as well when the game comes back on screen
  wake(fresh = false) {
    if (this.ready) { this.heard = performance.now(); return; }   // it was this phone that slept
    if (!this.alive || !this.again || (this.ws && this.ws.readyState < 2 && !fresh)) return;
    this.hangUp(); this.again();
  }
  async answer(m) {
    this.other = m.src;
    const pc = this.connect(NET.ice);
    this.trickle();
    try { await pc.setRemoteDescription(m.payload.sdp); await this.catchUp(); await pc.setLocalDescription(await pc.createAnswer()); this.signal('ANSWER', { sdp: pc.localDescription.toJSON() }); } catch (e) { if (this.pc === pc) this.drop(); }
  }
  // Knock at this code. If nobody is there yet it keeps knocking for a while; `nobody` tells the first time.
  join(code, nobody = () => {}) {
    let knocks = 0, due = false;
    const knock = () => { if (this.alive && !this.pc.remoteDescription) this.signal('OFFER', { sdp: this.pc.localDescription.toJSON() }); };
    this.other = NET.room + code;
    this.dial('deadeye-guest-' + word(12), async m => {
      if (m.type === 'OPEN') {
        const pc = this.connect(NET.ice);
        this.trickle();
        await pc.setLocalDescription(await pc.createOffer());
        knock();
      } else if (m.type === 'EXPIRE' || m.type === 'LEAVE') {
        if (due || !this.pc || this.pc.remoteDescription) return;
        if (!knocks) nobody();
        if (++knocks > 6) { this.end('nobody'); return; }
        due = true; setTimeout(() => { due = false; knock(); }, 1200);
      } else if (m.type === 'ANSWER') {
        this.giveUp = setTimeout(() => this.end('blocked'), 20000);
        try { await this.pc.setRemoteDescription(m.payload.sdp); await this.catchUp(); } catch (e) { this.end('blocked'); }
      } else this.candidate(m);
    }, () => { if (!this.pc?.remoteDescription) this.end('offline'); });
  }
  trickle() { this.pc.onicecandidate = e => { if (e.candidate) this.signal('CANDIDATE', { candidate: e.candidate.toJSON() }); }; }
  candidate(m) {
    if (m.type !== 'CANDIDATE' || (this.other && m.src !== this.other)) return;
    if (this.pc?.remoteDescription) this.pc.addIceCandidate(m.payload.candidate).catch(() => {}); else this.early.push(m.payload.candidate);
  }
  async catchUp() { for (const c of this.early.splice(0)) await this.pc.addIceCandidate(c).catch(() => {}); }

  dial(id, heard, cut) {
    let ws;
    this.token ||= word(10);   // the same one each time, so the service knows the room's owner is back
    try { ws = this.ws = new WebSocket(`${NET.server}peerjs?key=peerjs&id=${id}&token=${this.token}&version=1.5.5`); } catch (e) { this.end('offline'); return; }
    const slow = setTimeout(() => ws.close(), 12000);
    ws.onopen = () => { clearTimeout(slow); clearInterval(this.pulse); this.pulse = setInterval(() => ws.readyState === 1 && ws.send('{"type":"HEARTBEAT"}'), 5000); };
    ws.onmessage = e => { let m; try { m = JSON.parse(e.data); } catch (err) { return; } if (this.alive && !this.ready) heard(m); };
    ws.onclose = () => { clearTimeout(slow); if (this.ws === ws && this.alive && !this.ready) cut(); };
  }
  signal(type, payload) { if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ type, payload, dst: this.other })); }
  hangUp() { clearInterval(this.pulse); const ws = this.ws; this.ws = null; if (ws) { ws.onclose = ws.onmessage = null; ws.close(); } }

  // ---------------------------------------------------------- in the same room, with QR codes
  // First phone: the text of the code to show. Then hears the other phone's code with accept().
  async offerCode() {
    const pc = this.connect([]);
    await pc.setLocalDescription(await pc.createOffer());
    return this.pack('A');
  }
  // Second phone: reads the first one's code and gives the text to show back.
  async answerCode(text) {
    const sdp = unpack(text, 'A');
    if (!sdp) return null;
    const pc = this.connect([]);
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
    const places = [...s.matchAll(/a=candidate:\S+ 1 udp \d+ (\S+) (\d+) typ (?:host|srflx)/gi)].map(m => m[1] + ':' + m[2]).slice(0, 5);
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
