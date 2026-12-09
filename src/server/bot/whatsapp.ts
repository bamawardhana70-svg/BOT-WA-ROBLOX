import fs from 'node:fs';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  BufferJSON,
  DisconnectReason,
  extractMessageContent,
  fetchLatestBaileysVersion,
  generateWAMessageFromContent,
  initAuthCreds,
  makeCacheableSignalKeyStore,
  normalizeMessageContent,
  prepareWAMessageMedia,
  proto,
  type AuthenticationCreds,
  type AuthenticationState,
  type SignalDataSet,
  type SignalDataType,
  type SignalDataTypeMap,
  type SignalKeyStore,
  type WASocket,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import { normalizeWaPhone, store } from '../database/store.js';
import type { WhatsappSessionInfo } from '../types.js';
import {
  handleIncomingWhatsappCommand,
  isBotCommandOrBatchReply,
  type SendButtonsOptions,
} from './commands.js';

const BOT_PHOTO_PATH = path.resolve(
  process.cwd(),
  'public/assets/aistudio/IMG_20261208_182954_494_c486ff2a.jpg',
);

const TYPES_WITH_PREFIX_COLLISIONS: SignalDataType[] = ['sender-key', 'sender-key-memory'];

function useEncryptedStoreAuthState(): {
  state: AuthenticationState;
  saveCreds: () => void;
} {
  const authMap = store.getBaileysAuthMap();

  const readData = <T>(key: string): T | null => {
    const raw = authMap[key];
    if (!raw) return null;
    try {
      return JSON.parse(raw, BufferJSON.reviver) as T;
    } catch {
      return null;
    }
  };

  const writeData = (key: string, data: unknown): void => {
    if (data === null || data === undefined) {
      store.setBaileysAuthEntry(key, null);
    } else {
      store.setBaileysAuthEntry(key, JSON.stringify(data, BufferJSON.replacer));
    }
  };

  const creds: AuthenticationCreds = readData<AuthenticationCreds>('creds.json') || initAuthCreds();

  const keys: SignalKeyStore = {
    get: async <T extends keyof SignalDataTypeMap>(type: T, ids: string[]) => {
      const data: { [id: string]: SignalDataTypeMap[T] } = {};
      for (const id of ids) {
        let value = readData<SignalDataTypeMap[T]>(`${type}-${id}.json`);
        if (type === 'app-state-sync-key' && value) {
          value = proto.Message.AppStateSyncKeyData.fromObject(
            value as Record<string, unknown>,
          ) as unknown as SignalDataTypeMap[T];
        }
        if (value !== null && value !== undefined) {
          data[id] = value;
        }
      }
      return data;
    },
    set: async (data: SignalDataSet) => {
      for (const category of Object.keys(data) as Array<keyof SignalDataTypeMap>) {
        const catMap = data[category];
        if (!catMap) continue;
        for (const id of Object.keys(catMap)) {
          const value = catMap[id];
          writeData(`${category}-${id}.json`, value ?? null);
        }
      }
    },
    clear: async () => {
      for (const key of Object.keys(authMap)) {
        if (key !== 'creds.json') {
          store.setBaileysAuthEntry(key, null);
        }
      }
    },
    list: async function* <T extends keyof SignalDataTypeMap>(type: T) {
      const prefix = `${type}-`;
      const longerPrefixes = TYPES_WITH_PREFIX_COLLISIONS.filter(
        (other) => other !== type && other.startsWith(`${type}-`),
      ).map((other) => `${other}-`);

      for (const key of Object.keys(authMap)) {
        if (!key.startsWith(prefix) || !key.endsWith('.json')) continue;
        if (longerPrefixes.some((p) => key.startsWith(p))) continue;
        const id = key.slice(prefix.length, -'.json'.length);
        let value = readData<SignalDataTypeMap[T]>(key);
        if (type === 'app-state-sync-key' && value) {
          value = proto.Message.AppStateSyncKeyData.fromObject(
            value as Record<string, unknown>,
          ) as unknown as SignalDataTypeMap[T];
        }
        if (value !== null && value !== undefined) {
          yield [id, value] as const;
        }
      }
    },
    listIds: async function* <T extends keyof SignalDataTypeMap>(type: T) {
      const prefix = `${type}-`;
      const longerPrefixes = TYPES_WITH_PREFIX_COLLISIONS.filter(
        (other) => other !== type && other.startsWith(`${type}-`),
      ).map((other) => `${other}-`);

      for (const key of Object.keys(authMap)) {
        if (!key.startsWith(prefix) || !key.endsWith('.json')) continue;
        if (longerPrefixes.some((p) => key.startsWith(p))) continue;
        yield key.slice(prefix.length, -'.json'.length);
      }
    },
  };

  return {
    state: {
      creds,
      keys,
    },
    saveCreds: () => {
      writeData('creds.json', creds);
      store.persistNow();
    },
  };
}

function unwrapBaileysMessage(rawMessage: proto.IMessage | null | undefined): proto.IMessage | null {
  if (!rawMessage) return null;
  let current: proto.IMessage | null | undefined = normalizeMessageContent(rawMessage) || rawMessage;
  for (let depth = 0; depth < 6 && current; depth += 1) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
      continue;
    }
    if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
      continue;
    }
    if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
      continue;
    }
    if (current.viewOnceMessageV2Extension?.message) {
      current = current.viewOnceMessageV2Extension.message;
      continue;
    }
    if (current.editedMessage?.message) {
      current = current.editedMessage.message;
      continue;
    }
    if (current.deviceSentMessage?.message) {
      current = current.deviceSentMessage.message;
      continue;
    }
    if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
      continue;
    }
    const extracted = extractMessageContent(current);
    if (extracted && extracted !== current) {
      current = extracted;
      continue;
    }
    break;
  }
  return current || null;
}

function findContextInfo(content: proto.IMessage | null): proto.IContextInfo | undefined {
  if (!content) return undefined;
  return (
    content.extendedTextMessage?.contextInfo ||
    content.imageMessage?.contextInfo ||
    content.videoMessage?.contextInfo ||
    content.stickerMessage?.contextInfo ||
    content.documentMessage?.contextInfo ||
    content.buttonsResponseMessage?.contextInfo ||
    content.listResponseMessage?.contextInfo ||
    content.templateButtonReplyMessage?.contextInfo ||
    undefined
  );
}

function hasDownloadableImage(content: proto.IMessage | null): boolean {
  if (!content) return false;
  if (content.imageMessage || content.stickerMessage) return true;
  if (content.documentMessage?.mimetype?.toLowerCase().startsWith('image/')) return true;
  return false;
}

function extractTextFromBaileysMessage(rawMessage: proto.IMessage | null | undefined): string {
  const content = unwrapBaileysMessage(rawMessage);
  if (!content) return '';

  const nativeParamsRaw = content.interactiveResponseMessage?.nativeFlowResponseMessage?.paramsJson;
  if (nativeParamsRaw) {
    try {
      const parsed = JSON.parse(nativeParamsRaw) as {
        id?: string;
        selectedId?: string;
        selected_id?: string;
        selectedRowId?: string;
        display_text?: string;
      };
      const clickedId =
        parsed.id || parsed.selectedId || parsed.selected_id || parsed.selectedRowId || parsed.display_text;
      if (clickedId && String(clickedId).trim()) {
        return String(clickedId).trim();
      }
    } catch {
      // ignore malformed paramsJson
    }
  }

  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.documentWithCaptionMessage?.message?.documentMessage?.caption ||
    content.buttonsResponseMessage?.selectedButtonId ||
    content.buttonsResponseMessage?.selectedDisplayText ||
    content.listResponseMessage?.singleSelectReply?.selectedRowId ||
    content.listResponseMessage?.title ||
    content.templateButtonReplyMessage?.selectedId ||
    content.templateButtonReplyMessage?.selectedDisplayText ||
    content.interactiveResponseMessage?.body?.text ||
    ''
  );
}

class WhatsappBotManager {
  private sock: WASocket | null = null;
  private isConnecting = false;
  private manualStop = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private logger = pino({ level: 'silent' });
  private recentMessages = new Map<string, proto.IMessage>();
  private botSentMessageIds = new Set<string>();
  private botPhotoBuffer: Buffer | null | undefined = undefined;

  private getBotPhotoBuffer(): Buffer | null {
    if (this.botPhotoBuffer !== undefined) {
      return this.botPhotoBuffer;
    }
    try {
      if (fs.existsSync(BOT_PHOTO_PATH)) {
        this.botPhotoBuffer = fs.readFileSync(BOT_PHOTO_PATH);
        return this.botPhotoBuffer;
      }
    } catch {
      // ignore photo read error
    }
    this.botPhotoBuffer = null;
    return null;
  }

  private rememberBotMessageId(id?: string | null): void {
    if (!id) return;
    this.botSentMessageIds.add(id);
    if (this.botSentMessageIds.size > 500) {
      const first = this.botSentMessageIds.values().next().value;
      if (first) this.botSentMessageIds.delete(first);
    }
  }

  private rememberIncomingMessage(id?: string | null, msg?: proto.IMessage | null): void {
    if (!id || !msg) return;
    this.recentMessages.set(id, msg);
    if (this.recentMessages.size > 500) {
      const first = this.recentMessages.keys().next().value;
      if (first) this.recentMessages.delete(first);
    }
  }

  private closeActiveSocket(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sock) {
      try {
        this.sock.ev.removeAllListeners('connection.update');
        this.sock.ev.removeAllListeners('creds.update');
        this.sock.ev.removeAllListeners('messages.upsert');
        this.sock.end(undefined);
      } catch {
        // ignore close error
      }
      this.sock = null;
    }
  }

  public async connect(phoneNumber?: string, forceFreshPairing = false): Promise<WhatsappSessionInfo> {
    if (this.isConnecting) {
      return store.getSessionInfo();
    }

    this.isConnecting = true;
    this.manualStop = false;

    try {
      const cleanPhone = (phoneNumber || store.getSessionInfo().phoneNumber || '').replace(/\D/g, '');
      if (forceFreshPairing) {
        this.closeActiveSocket();
        store.clearBaileysAuth();
      } else {
        this.closeActiveSocket();
      }

      const { state, saveCreds } = useEncryptedStoreAuthState();
      const needsPairing = !state.creds.registered;

      if (needsPairing && (!cleanPhone || cleanPhone.length < 8 || cleanPhone.length > 16)) {
        throw new Error(
          'Valid WhatsApp phone number (e.g. 6281234567890) is required for 8-digit Pairing Code',
        );
      }

      store.updateSessionInfo({
        status: 'CONNECTING',
        phoneNumber: cleanPhone || store.getSessionInfo().phoneNumber,
        pairingCode: null,
        lastDisconnectReason: null,
      });

      const { version } = await fetchLatestBaileysVersion();

      const sock = makeWASocket({
        version,
        logger: this.logger,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, this.logger),
        },
        printQRInTerminal: false, // STRICTLY NO QR CODE
        browser: Browsers.ubuntu('Chrome'),
        syncFullHistory: false,
        markOnlineOnConnect: true,
        connectTimeoutMs: 30_000,
        getMessage: async (key) => {
          if (key.id && this.recentMessages.has(key.id)) {
            return this.recentMessages.get(key.id);
          }
          return undefined;
        },
      });

      this.sock = sock;

      sock.ev.on('creds.update', () => {
        saveCreds();
      });

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect } = update;

        if (connection === 'open') {
          const jid = sock.user?.id || null;
          const name = sock.user?.name || null;
          store.updateSessionInfo({
            status: 'CONNECTED',
            pairingCode: null,
            pairingExpiresAt: null,
            connectedJid: jid,
            connectedName: name,
            reconnectAttempts: 0,
            uptimeStartedAt: new Date().toISOString(),
            lastDisconnectReason: null,
          });
          store.addLog('INFO', 'WHATSAPP_BOT', `Connected to WhatsApp (${jid || 'linked device'})`);
        }

        if (connection === 'close') {
          const statusCode = (lastDisconnect?.error as { output?: { statusCode?: number } })?.output
            ?.statusCode;
          const reasonMsg =
            lastDisconnect?.error instanceof Error
              ? lastDisconnect.error.message
              : `code ${statusCode || 'unknown'}`;

          if (this.manualStop) {
            store.updateSessionInfo({
              status: 'DISCONNECTED',
              connectedJid: null,
              uptimeStartedAt: null,
              lastDisconnectReason: 'Disconnected by operator',
            });
            return;
          }

          if (statusCode === DisconnectReason.loggedOut) {
            store.clearBaileysAuth();
            store.updateSessionInfo({
              status: 'LOGGED_OUT',
              connectedJid: null,
              pairingCode: null,
              uptimeStartedAt: null,
              lastDisconnectReason: 'Logged out from WhatsApp Linked Devices',
            });
            store.addLog('WARN', 'WHATSAPP_BOT', 'Session logged out by WhatsApp. Re-pair required.');
            return;
          }

          const attempts = store.getSessionInfo().reconnectAttempts + 1;
          if (attempts > 6) {
            store.updateSessionInfo({
              status: 'DISCONNECTED',
              connectedJid: null,
              uptimeStartedAt: null,
              lastDisconnectReason: `Reconnect limit reached (${reasonMsg})`,
            });
            store.addLog(
              'ERROR',
              'WHATSAPP_BOT',
              `Stopped reconnecting after ${attempts - 1} attempts: ${reasonMsg}`,
            );
            return;
          }

          const delayMs = Math.min(30_000, 2000 * attempts);
          store.updateSessionInfo({
            status: 'RECONNECTING',
            reconnectAttempts: attempts,
            lastDisconnectReason: reasonMsg,
          });
          store.addLog(
            'WARN',
            'WHATSAPP_BOT',
            `Connection closed (${reasonMsg}). Reconnecting in ${delayMs / 1000}s...`,
          );

          this.reconnectTimer = setTimeout(() => {
            void this.connect(cleanPhone, false);
          }, delayMs);
        }
      });

      sock.ev.on('messages.upsert', async ({ messages, type }) => {
        for (const msg of messages) {
          this.rememberIncomingMessage(msg.key.id, msg.message);

          if (!msg.message) continue;
          if (msg.key.id && this.botSentMessageIds.has(msg.key.id)) continue;

          // Skip old history-sync backlog except very recent messages
          if (type !== 'notify') {
            const tsSec = Number(msg.messageTimestamp || 0);
            const ageSec = Math.floor(Date.now() / 1000) - tsSec;
            if (!tsSec || ageSec > 60) continue;
          }

          const remoteJid = msg.key.remoteJid || '';
          if (!remoteJid || remoteJid === 'status@broadcast') continue;

          const text = extractTextFromBaileysMessage(msg.message).trim();
          if (!text) continue;

          const keyExt = msg.key as {
            remoteJidAlt?: string;
            participantAlt?: string;
            participant?: string;
          };
          const isGroup = remoteJid.endsWith('@g.us');
          const senderSourceJid = isGroup
            ? keyExt.participantAlt || keyExt.participant || remoteJid
            : keyExt.remoteJidAlt || remoteJid;

          let waPhone = normalizeWaPhone(senderSourceJid.replace(/[:@].*$/, '')) || 'unknown';
          if (msg.key.fromMe && senderSourceJid.endsWith('@lid') && sock.user?.id) {
            const selfPhone = normalizeWaPhone(sock.user.id.replace(/[:@].*$/, ''));
            if (selfPhone) waPhone = selfPhone;
          }

          // For self-chat (fromMe) or group messages, only react to valid dot commands or active batch replies
          if (msg.key.fromMe || isGroup) {
            if (!isBotCommandOrBatchReply(waPhone, text)) {
              continue;
            }
          } else {
            // In DMs, also respond only when it's a dot command or active batch reply
            if (!isBotCommandOrBatchReply(waPhone, text)) {
              continue;
            }
          }

          store.addLog(
            'INFO',
            'WHATSAPP_MSG',
            `Received "${text.split(/\s+/)[0]}" from +${waPhone} (${remoteJid}, fromMe=${Boolean(msg.key.fromMe)})`,
          );

          const sendWithPhoto = async (
            jid: string,
            body: string,
            customImageBuffer?: Buffer,
          ): Promise<void> => {
            const photoBuf =
              customImageBuffer && customImageBuffer.length > 0
                ? customImageBuffer
                : this.getBotPhotoBuffer();
            if (photoBuf) {
              try {
                const sent = await sock.sendMessage(jid, {
                  image: photoBuf,
                  caption: body,
                });
                this.rememberBotMessageId(sent?.key?.id);
                return;
              } catch (imgErr) {
                store.addLog(
                  'WARN',
                  'WHATSAPP_MEDIA',
                  `Photo send fallback to text: ${imgErr instanceof Error ? imgErr.message : 'unknown'}`,
                );
              }
            }
            const sent = await sock.sendMessage(jid, { text: body });
            this.rememberBotMessageId(sent?.key?.id);
          };

          const sendButtonsMessage = async (
            jid: string,
            options: SendButtonsOptions,
          ): Promise<void> => {
            const nativeButtons: Array<{ name: string; buttonParamsJson: string }> = [];
            if (options.listButton && options.listButton.sections.length > 0) {
              nativeButtons.push({
                name: 'single_select',
                buttonParamsJson: JSON.stringify({
                  title: options.listButton.title,
                  sections: options.listButton.sections.map((sec) => ({
                    title: sec.title,
                    rows: sec.rows.map((row) => ({
                      header: row.header || '',
                      title: row.title,
                      description: row.description || '',
                      id: row.id,
                    })),
                  })),
                }),
              });
            }
            if (options.buttons && options.buttons.length > 0) {
              for (const btn of options.buttons) {
                nativeButtons.push({
                  name: 'quick_reply',
                  buttonParamsJson: JSON.stringify({
                    display_text: btn.text,
                    id: btn.id,
                  }),
                });
              }
            }

            if (nativeButtons.length === 0) {
              await sendWithPhoto(jid, options.body, options.imageBuffer);
              return;
            }

            try {
              const photoBuf =
                options.imageBuffer && options.imageBuffer.length > 0
                  ? options.imageBuffer
                  : this.getBotPhotoBuffer();
              let headerImage: proto.Message.IImageMessage | undefined;
              if (photoBuf) {
                try {
                  const uploaded = await prepareWAMessageMedia(
                    { image: photoBuf },
                    { upload: sock.waUploadToServer },
                  );
                  headerImage = uploaded.imageMessage || undefined;
                } catch {
                  // send without header image if upload fails
                }
              }

              const interactiveContent = proto.Message.InteractiveMessage.create({
                header: proto.Message.InteractiveMessage.Header.create({
                  title: options.title || '',
                  subtitle: options.subtitle || '',
                  hasMediaAttachment: Boolean(headerImage),
                  ...(headerImage ? { imageMessage: headerImage } : {}),
                }),
                body: proto.Message.InteractiveMessage.Body.create({
                  text: options.body,
                }),
                footer: proto.Message.InteractiveMessage.Footer.create({
                  text: options.footer || 'BAXDEV BOT',
                }),
                nativeFlowMessage: proto.Message.InteractiveMessage.NativeFlowMessage.create({
                  buttons: nativeButtons,
                  messageParamsJson: '',
                  messageVersion: 1,
                }),
              });

              const waMsg = generateWAMessageFromContent(
                jid,
                {
                  viewOnceMessage: {
                    message: {
                      messageContextInfo: {
                        deviceListMetadata: {},
                        deviceListMetadataVersion: 2,
                      },
                      interactiveMessage: interactiveContent,
                    },
                  },
                },
                { userJid: sock.user?.id || jid },
              );

              await sock.relayMessage(jid, waMsg.message!, {
                messageId: waMsg.key.id!,
                additionalNodes: [
                  {
                    tag: 'biz',
                    attrs: {},
                    content: [
                      {
                        tag: 'interactive',
                        attrs: { type: 'native_flow', v: '1' },
                        content: [
                          {
                            tag: 'native_flow',
                            attrs: { v: '9', name: 'mixed' },
                          },
                        ],
                      },
                    ],
                  },
                ],
              });
              this.rememberBotMessageId(waMsg.key.id);
            } catch (btnErr) {
              store.addLog(
                'WARN',
                'WHATSAPP_BUTTONS',
                `Interactive button fallback to photo+text: ${btnErr instanceof Error ? btnErr.message : 'unknown'}`,
              );
              await sendWithPhoto(jid, options.body, options.imageBuffer);
            }
          };

          try {
            await handleIncomingWhatsappCommand({
              waJid: remoteJid,
              waPhone,
              text,
              sendText: sendWithPhoto,
              sendButtons: sendButtonsMessage,
              sendSticker: async (jid, stickerBuffer) => {
                const sent = await sock.sendMessage(jid, { sticker: stickerBuffer });
                this.rememberBotMessageId(sent?.key?.id);
              },
              getImageBuffer: async () => {
                const unwrapped = unwrapBaileysMessage(msg.message);
                if (hasDownloadableImage(unwrapped) && unwrapped) {
                  const buf = await sock.downloadMediaMessage(
                    { key: msg.key, message: unwrapped },
                    'buffer',
                    {},
                    {
                      logger: this.logger,
                      reuploadRequest: sock.updateMediaMessage,
                    },
                  );
                  return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
                }

                const ctx = findContextInfo(unwrapped);
                if (ctx?.quotedMessage) {
                  const quotedUnwrapped = unwrapBaileysMessage(ctx.quotedMessage);
                  if (hasDownloadableImage(quotedUnwrapped) && quotedUnwrapped) {
                    const buf = await sock.downloadMediaMessage(
                      {
                        key: {
                          remoteJid,
                          fromMe: false,
                          id: ctx.stanzaId || msg.key.id || 'quoted',
                          participant: ctx.participant,
                        },
                        message: quotedUnwrapped,
                      },
                      'buffer',
                      {},
                      {
                        logger: this.logger,
                        reuploadRequest: sock.updateMediaMessage,
                      },
                    );
                    return Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
                  }
                }
                return null;
              },
              sendDocument: async (jid, buffer, fileName, mimetype, caption) => {
                const sent = await sock.sendMessage(jid, {
                  document: buffer,
                  fileName,
                  mimetype,
                  caption,
                });
                this.rememberBotMessageId(sent?.key?.id);
              },
            });
          } catch (err) {
            const errMsg = err instanceof Error ? err.message : 'unknown error';
            store.addLog('ERROR', 'WHATSAPP_CMD', `Command failed for +${waPhone}: ${errMsg}`);
          }
        }
      });

      if (needsPairing && cleanPhone) {
        await new Promise((r) => setTimeout(r, 1800));
        if (this.sock !== sock) {
          return store.getSessionInfo();
        }
        const rawCode = await sock.requestPairingCode(cleanPhone);
        const formatted = rawCode.length === 8 ? `${rawCode.slice(0, 4)}-${rawCode.slice(4)}` : rawCode;
        const expiresAt = new Date(Date.now() + 180_000).toISOString();

        store.updateSessionInfo({
          status: 'PAIRING_PENDING',
          phoneNumber: cleanPhone,
          pairingCode: formatted,
          pairingExpiresAt: expiresAt,
        });
        store.addLog('INFO', 'WHATSAPP_PAIRING', `Generated 8-digit pairing code for ${cleanPhone}`);
      }

      return store.getSessionInfo();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to initialize WhatsApp connection';
      store.updateSessionInfo({
        status: 'DISCONNECTED',
        pairingCode: null,
        lastDisconnectReason: msg,
      });
      store.addLog('ERROR', 'WHATSAPP_BOT', msg);
      throw err;
    } finally {
      this.isConnecting = false;
    }
  }

  public async disconnect(logout = false): Promise<WhatsappSessionInfo> {
    this.manualStop = true;
    if (logout && this.sock) {
      try {
        await this.sock.logout();
      } catch {
        // ignore logout error
      }
      store.clearBaileysAuth();
    }
    this.closeActiveSocket();
    return store.updateSessionInfo({
      status: logout ? 'LOGGED_OUT' : 'DISCONNECTED',
      pairingCode: null,
      connectedJid: null,
      uptimeStartedAt: null,
      reconnectAttempts: 0,
      lastDisconnectReason: logout ? 'Logged out by operator' : 'Disconnected by operator',
    });
  }

  public async autoRestoreIfRegistered(): Promise<void> {
    if (store.hasBaileysCreds()) {
      store.addLog(
        'INFO',
        'WHATSAPP_BOOT',
        'Found saved WhatsApp credentials; attempting automatic session restore',
      );
      try {
        await this.connect(undefined, false);
      } catch (err) {
        store.addLog(
          'WARN',
          'WHATSAPP_BOOT',
          `Auto-restore deferred: ${err instanceof Error ? err.message : 'unknown'}`,
        );
      }
    }
  }

  public async shutdownGracefully(): Promise<void> {
    this.manualStop = true;
    this.closeActiveSocket();
    store.persistNow();
  }
}

export const whatsappBot = new WhatsappBotManager();
