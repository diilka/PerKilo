import { randomBytes } from 'node:crypto';
import { DEFAULT_MAX_REMOTE_MESSAGE_BYTES } from './validation.mjs';

/**
 * Encodes a single RFC 6455 WebSocket frame (pure Node, zero external dependencies).
 * Adapted from PerplexiCode-Kilo `src/core/remoteCore.ts` (`encodeWsFrame`).
 *
 * @param {number} opcode
 * @param {Buffer} payload
 * @param {boolean} mask
 * @returns {Buffer}
 */
export function encodeWsFrame(opcode, payload, mask) {
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len <= 0xffff) headerLen += 2;
  else if (len > 0xffff) headerLen += 8;
  if (mask) headerLen += 4;

  const frame = Buffer.allocUnsafe(headerLen + len);
  frame[0] = 0x80 | (opcode & 0x0f);
  let offset = 2;
  const maskBit = mask ? 0x80 : 0x00;
  if (len < 126) {
    frame[1] = maskBit | len;
  } else if (len <= 0xffff) {
    frame[1] = maskBit | 126;
    frame.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    frame[1] = maskBit | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }

  if (mask) {
    const maskKey = randomBytes(4);
    maskKey.copy(frame, offset);
    offset += 4;
    for (let i = 0; i < len; i += 1) {
      frame[offset + i] = payload[i] ^ maskKey[i & 3];
    }
  } else {
    payload.copy(frame, offset);
  }
  return frame;
}

/**
 * Minimal RFC 6455 WebSocket stream adapter.
 * Adapted from PerplexiCode-Kilo `src/core/remoteCore.ts` (`WsStreamAdapter`).
 */
export class WsStreamAdapter {
  /**
   * @param {import('node:stream').Duplex} socket
   * @param {boolean} maskOutbound
   * @param {(text: string) => void} onTextMessage
   * @param {() => void} onClose
   * @param {number} [maxMessageBytes]
   */
  constructor(socket, maskOutbound, onTextMessage, onClose, maxMessageBytes = DEFAULT_MAX_REMOTE_MESSAGE_BYTES) {
    this.socket = socket;
    this.maskOutbound = maskOutbound;
    this.onTextMessage = onTextMessage;
    this.onClose = onClose;
    this.maxMessageBytes = maxMessageBytes;
    this.buffer = Buffer.alloc(0);
    /** @type {Buffer[]} */
    this.fragments = [];
    this.fragmentBytes = 0;
    this.fragmentOpcode = 0;
    this.closed = false;

    socket.on('data', (chunk) => this.#onData(Buffer.from(chunk)));
    socket.on('close', () => this.#handleClose());
    socket.on('end', () => this.#handleClose());
    socket.on('error', () => this.#handleClose());
  }

  /**
   * @param {string} text
   */
  sendText(text) {
    if (this.closed) return;
    const payload = Buffer.from(text, 'utf8');
    if (payload.length > this.maxMessageBytes) {
      throw new Error(`WebSocket outbound frame exceeds max size (${payload.length} > ${this.maxMessageBytes}).`);
    }
    const frame = encodeWsFrame(0x01, payload, this.maskOutbound);
    try {
      this.socket.write(frame);
    } catch {
      this.#handleClose();
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.socket.write(encodeWsFrame(0x08, Buffer.alloc(0), this.maskOutbound));
      this.socket.end();
    } catch {
      try {
        this.socket.destroy();
      } catch {
        // ignore
      }
    }
    this.onClose();
  }

  #handleClose() {
    if (this.closed) return;
    this.closed = true;
    this.onClose();
  }

  /**
   * @param {Buffer} chunk
   */
  #onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const first = this.buffer[0];
      const second = this.buffer[1];
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let payloadLen = second & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const big = this.buffer.readBigUInt64BE(2);
        if (big > BigInt(this.maxMessageBytes)) {
          this.close();
          return;
        }
        payloadLen = Number(big);
        offset = 10;
      }

      if (payloadLen > this.maxMessageBytes) {
        this.close();
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (this.buffer.length < offset + maskLen + payloadLen) {
        return;
      }

      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const maskKey = this.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          unmasked[i] = payload[i] ^ maskKey[i & 3];
        }
        payload = unmasked;
      }
      this.buffer = this.buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x08) {
        this.close();
        return;
      }
      if (opcode === 0x09) {
        if (!this.closed) {
          try {
            this.socket.write(encodeWsFrame(0x0a, payload, this.maskOutbound));
          } catch {
            // ignore
          }
        }
        continue;
      }
      if (opcode === 0x0a) {
        continue;
      }

      if (opcode === 0x00) {
        this.fragmentBytes += payload.length;
        if (this.fragmentBytes > this.maxMessageBytes) {
          this.close();
          return;
        }
        this.fragments.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragments);
          this.fragments = [];
          this.fragmentBytes = 0;
          if (this.fragmentOpcode === 0x01) {
            this.onTextMessage(full.toString('utf8'));
          }
          this.fragmentOpcode = 0;
        }
      } else if (opcode === 0x01 || opcode === 0x02) {
        if (fin) {
          if (opcode === 0x01) {
            this.onTextMessage(payload.toString('utf8'));
          }
        } else {
          this.fragmentOpcode = opcode;
          this.fragments = [payload];
          this.fragmentBytes = payload.length;
        }
      }
    }
  }
}
