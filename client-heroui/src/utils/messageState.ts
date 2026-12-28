import { A2UIPayload, Message } from "./types";

const hasCanonicalPosition = (message: Message): message is Message & { position: number } => (
  typeof message.position === "number"
  && Number.isSafeInteger(message.position)
  && message.position >= 0
);

const batchKey = (message: Message) => (
  message.clientBatchId && message.clientBatchIndex !== undefined
    ? `${message.clientId}:${message.clientBatchId}`
    : undefined
);

const orderBatchMembers = (messages: Message[]) => {
  const batchMembers = new Map<string, Message[]>();
  messages.forEach(message => {
    const key = batchKey(message);
    if (!key) return;
    const members = batchMembers.get(key) || [];
    members.push(message);
    batchMembers.set(key, members);
  });
  batchMembers.forEach(members => members.sort((a, b) => (
    (a.clientBatchIndex! - b.clientBatchIndex!) || a.id.localeCompare(b.id)
  )));
  const emitted = new Set<string>();
  return messages.flatMap(message => {
    const key = batchKey(message);
    if (!key) return [message];
    if (emitted.has(key)) return [];
    emitted.add(key);
    return batchMembers.get(key) || [message];
  });
};

const orderLegacyMessages = (messages: Message[]) => {
  const chronological = [...messages].sort((a, b) => {
    const timeA = new Date(a.timestamp).getTime();
    const timeB = new Date(b.timestamp).getTime();

    const safeTimeA = Number.isFinite(timeA) ? timeA : 0;
    const safeTimeB = Number.isFinite(timeB) ? timeB : 0;

    if (safeTimeA !== safeTimeB) {
      return safeTimeA - safeTimeB;
    }

    const aIsStreamingAi = a.clientId === "ai_assistant" && a.status === "streaming";
    const bIsStreamingAi = b.clientId === "ai_assistant" && b.status === "streaming";

    if (aIsStreamingAi !== bIsStreamingAi) {
      return aIsStreamingAi ? 1 : -1;
    }

    return a.id.localeCompare(b.id);
  });
  return orderBatchMembers(chronological);
};

export const sortMessages = (messages: Message[]) => {
  const unsettledBatchKeys = new Set(messages.flatMap(message => {
    const key = batchKey(message);
    return key && (message.deliveryStatus === "pending" || message.deliveryStatus === "failed")
      ? [key]
      : [];
  }));
  const optimisticTail: Message[] = [];
  const durable: Message[] = [];
  messages.forEach(message => {
    const key = batchKey(message);
    if (
      message.deliveryStatus === "pending"
      || message.deliveryStatus === "failed"
      || (key !== undefined && unsettledBatchKeys.has(key))
    ) {
      optimisticTail.push(message);
    } else {
      durable.push(message);
    }
  });

  const positionedCount = durable.filter(hasCanonicalPosition).length;
  const orderedDurable = positionedCount === durable.length && durable.length > 0
    ? durable
      .map((message, index) => ({ message, index }))
      .sort((left, right) => (
        left.message.position! - right.message.position! || left.index - right.index
      ))
      .map(item => item.message)
    : positionedCount === 0
      ? orderLegacyMessages(durable)
      // A rolling deployment or a pre-v5 browser cache can temporarily mix
      // positioned and legacy durable messages. Preserve their current order
      // until a replacement snapshot provides a complete canonical window;
      // treating every missing position as "infinity" would jump history to
      // the bottom and creates a non-transitive comparator.
      : durable;

  return [...orderedDurable, ...orderBatchMembers(optimisticTail)];
};

export const markMessageSent = (message: Message): Message => ({
  ...message,
  deliveryStatus: message.deliveryStatus === "failed" ? "failed" : "sent",
  deliveryError: undefined,
});

export const sameDelivery = (local: Message, saved: Message) => {
  if (local.roomId !== saved.roomId || local.clientId !== saved.clientId || local.clientMessageId !== saved.clientMessageId) return false;
  if (local.deliveryStatus === "sent" || (local.deliveryAction !== "personal" && local.deliveryAction !== "personal-choice")) return true;

  // Personal inputs can be refused even if another request with this ID was saved.
  const images = local.codeAgentImageMessageIds ?? [];
  const savedImages = saved.codeAgentImageMessageIds ?? [];
  if (local.content !== saved.content || images.length !== savedImages.length || images.some((id, index) => savedImages[index] !== id)) return false;
  const state = saved.codeAgentQueuedInput?.state;
  return !!saved.turnId || (local.deliveryAction === "personal" && (state === "queued" || state === "starting"));
};

const withDeliveryDetails = (saved: Message, previous: Message): Message => ({
  ...saved,
  ...(!hasCanonicalPosition(saved) && hasCanonicalPosition(previous) ? { position: previous.position } : {}),
  // Keep a mixed send in the sender's display order as uploads and text settle.
  timestamp: previous.timestamp,
  ...(!saved.clientBatchId && previous.clientBatchId
    ? { clientBatchId: previous.clientBatchId, clientBatchIndex: previous.clientBatchIndex }
    : {}),
  ...(!saved.deliveryAction && previous.deliveryAction ? { deliveryAction: previous.deliveryAction } : {}),
  ...(previous.localMediaPreviewUrl ? { localMediaPreviewUrl: previous.localMediaPreviewUrl } : {}),
});

// Apply local delivery state only to the rendered list. A membership update,
// unrelated message or older page cannot acknowledge a send or change its error.
export const mergeLocalDeliveries = (
  roomId: string,
  canonical: Message[],
  previous: Message[],
  deletedIds?: ReadonlySet<string>,
) => {
  const local = new Map<string, Message>();
  for (const message of previous) {
    if (message.roomId !== roomId) continue;
    // Between ACK and replay a sent row is visible only in React. Keep it
    // through incremental events, but respect deletions and fresh snapshots.
    if (message.deliveryStatus === "pending" || message.deliveryStatus === "failed"
      || (message.deliveryStatus === "sent" && deletedIds && !deletedIds.has(message.id))) {
      local.set(message.clientMessageId ?? message.id, message);
    }
  }
  if (!local.size) return canonical;

  const merged = canonical.map(message => {
    const key = message.clientMessageId ?? message.id;
    const prior = local.get(key);
    if (!prior || !sameDelivery(prior, message)) return message;
    local.delete(key);
    if (prior.deliveryStatus === "sent" && !prior.localMediaPreviewUrl) return message;
    return withDeliveryDetails(markMessageSent(message), prior);
  });
  return local.size ? sortMessages([...merged, ...local.values()]) : merged;
};

export const upsertMessage = (messages: Message[], message: Message) => {
  const serverMessage = message.clientMessageId ? markMessageSent(message) : message;

  if (serverMessage.clientMessageId) {
    const clientMessageIndex = messages.findIndex(existing => sameDelivery(existing, serverMessage));
    if (clientMessageIndex !== -1) {
      const next = [...messages];
      next[clientMessageIndex] = withDeliveryDetails(serverMessage, messages[clientMessageIndex]);
      return sortMessages(next);
    }
  }

  const idIndex = messages.findIndex(existing => existing.id === serverMessage.id);
  if (idIndex !== -1) {
    const next = [...messages];
    const existing = messages[idIndex];
    next[idIndex] = {
      ...serverMessage,
      // A retained pre-position room event can replay after a position-rich
      // snapshot during rollout. Do not discard the canonical key already
      // known for that durable row.
      ...(!hasCanonicalPosition(serverMessage) && hasCanonicalPosition(existing)
        ? { position: existing.position }
        : {}),
    };
    return sortMessages(next);
  }

  return sortMessages([...messages, serverMessage]);
};

export const addOptimisticMessage = (messages: Message[], optimisticMessage: Message) => {
  if (messages.some(message => message.id === optimisticMessage.id)) {
    return messages;
  }

  if (
    optimisticMessage.clientMessageId &&
    messages.some(message => sameDelivery(message, optimisticMessage))
  ) {
    return messages;
  }

  return sortMessages([...messages, optimisticMessage]);
};

export const replaceOptimisticMessage = (
  messages: Message[],
  clientMessageId: string,
  savedMessage: Message
) => {
  const confirmed = { ...savedMessage, clientMessageId };
  // A room event can settle, edit or delete the row before its ACK arrives.
  if (!messages.some(message => sameDelivery(message, confirmed) &&
    (message.deliveryStatus === "pending" || message.deliveryStatus === "failed"))) return messages;
  return upsertMessage(messages, confirmed);
};

export const markOptimisticMessageFailed = (
  messages: Message[],
  clientMessageId: string,
  deliveryError?: string
) => {
  return messages.map(message =>
    message.clientMessageId === clientMessageId && message.deliveryStatus === "pending"
      ? { ...message, deliveryStatus: "failed" as const, deliveryError }
      : message
  );
};

export const getMessageById = (messages: Message[], messageId: string) => {
  return messages.find(message => message.id === messageId) || null;
};

export const editMessageContent = (messages: Message[], messageId: string, newContent: string) => {
  return messages.map(message => {
    if (message.id !== messageId) {
      return message;
    }

    const { uiPayload: _uiPayload, ...rest } = message;
    return { ...rest, content: newContent };
  });
};

export const replaceMessage = (messages: Message[], updatedMessage: Message) => {
  return messages.map(message =>
    message.id === updatedMessage.id ? updatedMessage : message
  );
};

export const deleteMessageById = (messages: Message[], messageId: string) => {
  return messages.filter(message => message.id !== messageId);
};

export const editMessageAndTruncateAfter = (
  messages: Message[],
  messageId: string,
  newContent: string
): { found: boolean; messages: Message[] } => {
  const messageIndex = messages.findIndex(message => message.id === messageId);
  if (messageIndex === -1) {
    return { found: false, messages };
  }

  const { uiPayload: _uiPayload, ...editedMessage } = messages[messageIndex];
  return {
    found: true,
    messages: [
      ...messages.slice(0, messageIndex),
      { ...editedMessage, content: newContent },
    ],
  };
};

export const truncateBeforeMessage = (
  messages: Message[],
  messageId: string
): { found: boolean; messages: Message[] } => {
  const messageIndex = messages.findIndex(message => message.id === messageId);
  if (messageIndex === -1) {
    return { found: false, messages };
  }

  return { found: true, messages: messages.slice(0, messageIndex) };
};

export const appendAIChunk = (messages: Message[], messageId: string, chunk: string) => {
  return messages.map(message =>
    message.id === messageId
      ? { ...message, content: (message.content || "") + chunk, status: "streaming" as const }
      : message
  );
};

export const resetStreamingAIMessage = (messages: Message[], messageId: string) => (
  messages.map(message => {
    if (message.id !== messageId || message.messageType !== 'ai' || message.status !== 'streaming') {
      return message;
    }
    const {
      uiPayload: _uiPayload,
      usage: _usage,
      cost: _cost,
      ...baseline
    } = message;
    return { ...baseline, content: '' };
  })
);

const mergeA2UIPayloads = (current: A2UIPayload | undefined, incoming: A2UIPayload): A2UIPayload => {
  if (!current || current.format !== incoming.format || current.version !== incoming.version) {
    return incoming;
  }

  return {
    ...current,
    messages: [...current.messages, ...incoming.messages],
  };
};

export const appendA2UIPayload = (messages: Message[], messageId: string, uiPayload?: A2UIPayload) => {
  if (!uiPayload) return messages;

  return messages.map(message =>
    message.id === messageId
      ? {
          ...message,
          uiPayload: mergeA2UIPayloads(message.uiPayload, uiPayload),
        }
      : message
  );
};

export const completeAIMessage = (
  messages: Message[],
  messageId: string,
  updates: Pick<Message, "aiModel" | "usage" | "cost" | "uiPayload"> & { content?: string }
) => {
  return messages.map(message =>
    message.id === messageId
      ? {
          ...message,
          content: updates.content ?? message.content,
          status: "complete" as const,
          aiModel: updates.aiModel ?? message.aiModel,
          usage: updates.usage ?? message.usage,
          cost: updates.cost ?? message.cost,
          uiPayload: updates.uiPayload ?? message.uiPayload,
        }
      : message
  );
};

export const failAIMessage = (
  messages: Message[],
  messageId: string,
  error: string,
) => messages.map(message => (
  message.id === messageId
    ? {
        ...message,
        content: message.content.trim().length > 0 ? message.content : error,
        status: "error" as const,
      }
    : message
));
