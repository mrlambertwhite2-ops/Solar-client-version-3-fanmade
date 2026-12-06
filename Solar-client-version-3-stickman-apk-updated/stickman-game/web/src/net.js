// Networking over WebRTC (PeerJS). The host runs the Server; everyone (host included)
// talks to it through the same { send(msg) } / onMessage(msg) interface.
import { Peer } from 'peerjs';
import { Server } from './server.js';
import { PEER_PREFIX, PEER_OPTIONS, COLORS } from './config.js';

// player-chosen text is untrusted: no control characters or markup, max 12 chars
const cleanName = (n) => String(n ?? '').replace(/[\u0000-\u001f\u007f<>&"'`]/g, '').trim().slice(0, 12) || 'Player';

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const makeCode = () => Array.from({ length: 5 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join('');

// Host (or offline solo): runs the authoritative server locally.
export class HostNet {
  constructor({ online, name, color, bots = 0, onMessage, onStatus }) {
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.localId = 'host';
    this.conns = new Map();
    this.server = new Server((to, msg) => this.route(to, msg));
    this.banned = new Set();        // kicked peer ids and names stay out of this room
    this.server.onKick = (id, reason, name) => {
      this.banned.add(id); this.banned.add('name:' + String(name).toLowerCase());
      const c = this.conns.get(id);
      this.conns.delete(id);
      if (c) { try { c.send({ t: 'kicked', reason }); } catch (e) { /* closed */ } setTimeout(() => c.close(), 600); }
    };
    this.code = '';
    this.server.addPlayer(this.localId, name, color);
    for (let i = 0; i < bots; i++) this.server.addBot();
    this.timer = setInterval(() => this.server.tick(1 / 30), 1000 / 30);
    if (online) this.open(0);
  }

  open(attempt) {
    this.code = makeCode();
    this.onStatus?.('กำลังสร้างห้อง...');
    const peer = new Peer(PEER_PREFIX + this.code, PEER_OPTIONS);
    this.peer = peer;
    peer.on('open', () => this.onStatus?.('ready', this.code));
    peer.on('error', (e) => {
      if (e.type === 'unavailable-id' && attempt < 3) { peer.destroy(); this.open(attempt + 1); return; }
      if (e.type === 'peer-unavailable') return;
      this.onStatus?.('error', `ออนไลน์ไม่ได้ (${e.type}) — ยังเล่นกับบอทได้`);
    });
    peer.on('disconnected', () => { if (!this.closed) peer.reconnect(); });
    peer.on('connection', (conn) => {
      conn.on('data', (m) => {
        if (m && m.t === 'hello' && !this.conns.has(conn.peer)) {
          const name = cleanName(m.name);
          if (this.banned.has(conn.peer) || this.banned.has('name:' + name.toLowerCase())) {
            conn.send({ t: 'kicked', reason: 'ถูกแบนจากห้องนี้' }); setTimeout(() => conn.close(), 500); return;
          }
          if (this.conns.size >= 7) { conn.send({ t: 'full' }); setTimeout(() => conn.close(), 500); return; }
          this.conns.set(conn.peer, conn);
          conn.send({ t: 'welcome', id: conn.peer, code: this.code });
          this.server.addPlayer(conn.peer, name, COLORS.includes(m.color) ? m.color : COLORS[0]);
        } else if (this.conns.has(conn.peer)) {
          this.server.onMessage(conn.peer, m);
        }
      });
      const drop = () => { if (this.conns.delete(conn.peer)) this.server.removePlayer(conn.peer); };
      conn.on('close', drop);
      conn.on('error', drop);
    });
  }

  route(to, msg) {
    if (to === null) {
      this.onMessage(msg);
      for (const c of this.conns.values()) if (c.open) c.send(msg);
    } else if (to === this.localId) this.onMessage(msg);
    else { const c = this.conns.get(to); if (c && c.open) c.send(msg); }
  }

  send(msg) { this.server.onMessage(this.localId, msg); }
  addBot() { this.server.addBot(); }

  close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const c of this.conns.values()) c.close();
    this.peer?.destroy();
  }
}

// Client: connects to a host by room code.
export class ClientNet {
  constructor({ code, name, color, onMessage, onStatus }) {
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.code = code.toUpperCase();
    this.localId = null;
    onStatus?.('กำลังเชื่อมต่อ...');
    const peer = new Peer(PEER_OPTIONS);
    this.peer = peer;
    peer.on('open', () => {
      const conn = peer.connect(PEER_PREFIX + this.code, { serialization: 'json', reliable: true });
      this.conn = conn;
      const timeout = setTimeout(() => { if (!this.localId) onStatus?.('error', 'เชื่อมต่อไม่สำเร็จ ลองใหม่อีกครั้ง'); }, 15000);
      conn.on('open', () => conn.send({ t: 'hello', name, color }));
      conn.on('data', (m) => {
        if (m.t === 'welcome') { clearTimeout(timeout); this.localId = m.id; onStatus?.('ready', this.code); }
        else if (m.t === 'full') onStatus?.('error', 'ห้องเต็มแล้ว');
        this.onMessage(m);
      });
      conn.on('close', () => { if (!this.closed) onStatus?.('error', 'หลุดจากห้อง (เจ้าของห้องออกแล้ว?)'); });
    });
    peer.on('error', (e) => {
      onStatus?.('error', e.type === 'peer-unavailable' ? 'ไม่พบห้องนี้ ตรวจรหัสอีกครั้ง' : `เชื่อมต่อไม่ได้ (${e.type})`);
    });
  }

  send(msg) { if (this.conn && this.conn.open) this.conn.send(msg); }
  addBot() {}
  close() { this.closed = true; this.peer?.destroy(); }
}
