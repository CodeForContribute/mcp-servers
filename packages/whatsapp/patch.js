/**
 * Runtime workaround for whatsapp-web.js 1.34.7 vs current WhatsApp Web builds.
 *
 * WhatsApp renamed the internal id field `_serialized` -> `$1`. The library's
 * `getChatModel` still reads `chat.id._serialized` and feeds it to
 * `createWid()`, which throws for every group chat. Because the library maps
 * chats through `Promise.all`, one bad group takes down all of `getChats()`.
 *
 * The same rename breaks message ids, so we normalize those too — otherwise
 * every `msg.id._serialized` is undefined and no message can be fetched by id.
 *
 * We replace `getChatModel` with a version that:
 *   - resolves the id through `_serialized ?? $1`
 *   - derives isGroup from the id suffix instead of group metadata
 *   - never calls createWid()/GroupMetadata.update(), which we don't need for
 *     listing chats or reading messages
 *
 * Upstream: wwebjs/whatsapp-web.js#201845
 */
export async function applyRuntimePatches(client) {
  await client.pupPage.evaluate(() => {
    // Normalize a WhatsApp id object to its string form across both field names.
    const sid = (idObj) =>
      idObj?._serialized ?? idObj?.$1 ?? (typeof idObj === 'string' ? idObj : undefined);
    window.WWebJS.__sid = sid;

    window.WWebJS.getChatModel = async (chat, { isChannel = false } = {}) => {
      if (!chat) return null;

      const model = chat.serialize();
      const id = sid(chat.id) ?? sid(model.id);

      // Downstream library code still reads `_serialized`; backfill it.
      if (model.id && typeof model.id === 'object' && !model.id._serialized && id) {
        model.id._serialized = id;
      }

      model.isGroup = typeof id === 'string' && id.endsWith('@g.us');
      model.isMuted = chat.mute?.expiration !== 0;
      model.formattedTitle = chat.formattedTitle;

      if (isChannel) {
        try {
          model.isChannel = window.require('WAWebChatGetters').getIsNewsletter(chat);
        } catch {
          model.isChannel = false;
        }
      }

      // Best-effort only: participant metadata is not needed to list or read.
      if (chat.groupMetadata) {
        try {
          model.groupMetadata = chat.groupMetadata.serialize();
          model.isReadOnly = chat.groupMetadata.announce;
        } catch {
          /* group details unavailable on this build */
        }
      }

      delete model.msgs;
      return model;
    };

    // Message ids suffer the same rename: the serialized form lives in `$1`,
    // and the library's own getMessageModel overwrites `id.remote` with
    // `undefined` when it can't read `_serialized` off the Wid. Normalize both,
    // so ids round-trip through getMessageById() for replies and media.
    const origGetMessageModel = window.WWebJS.getMessageModel;
    window.WWebJS.getMessageModel = (message) => {
      const model = origGetMessageModel(message);
      if (model?.id && typeof model.id === 'object') {
        const id = sid(model.id) ?? sid(message?.id) ?? message?.id?.toString?.();
        if (!model.id._serialized && id) model.id._serialized = id;

        if (model.id.remote === undefined || typeof model.id.remote === 'object') {
          const remote =
            sid(message?.id?.remote) ?? message?.id?.remote?.toString?.();
          if (remote) model.id.remote = remote;
        }
      }
      return model;
    };
  });
}
