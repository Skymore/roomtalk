import React from "react";
import { renderMarkdown as renderA2UIMarkdown } from "@a2ui/markdown-it";
import { MessageProcessor } from "@a2ui/web_core/v0_9";
import type { A2uiClientAction, A2uiMessage, SurfaceModel } from "@a2ui/web_core/v0_9";
import {
  A2uiSurface,
  MarkdownContext,
  basicCatalog,
} from "@a2ui/react/v0_9";
import type { ReactComponentImplementation } from "@a2ui/react/v0_9";
import { A2UIActionEvent, A2UIPayload } from "../utils/types";
import "./A2UIRenderer.css";

interface A2UIRendererProps {
  payload: A2UIPayload;
  roomId: string;
  messageId: string;
  onAction?: (action: A2UIActionEvent) => void;
}

// A replayed PostgreSQL jsonb payload may reorder keys. Keep local form state
// when only the wire representation changed. Live appends share object references.
function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const entries = Object.entries(left);
  return entries.length === Object.keys(right).length && entries.every(([key, value]) => (
    Object.hasOwn(right, key) && sameJsonValue(value, (right as Record<string, unknown>)[key])
  ));
}

export const A2UIRenderer: React.FC<A2UIRendererProps> = ({ payload, roomId, messageId, onAction }) => {
  const onActionRef = React.useRef(onAction);
  const processedRef = React.useRef<A2uiMessage[]>([]);
  const processorRef = React.useRef<MessageProcessor<ReactComponentImplementation> | null>(null);
  const [surfaces, setSurfaces] = React.useState<Array<SurfaceModel<ReactComponentImplementation>>>([]);

  React.useEffect(() => {
    onActionRef.current = onAction;
  }, [onAction]);

  React.useEffect(() => {
    const processor = new MessageProcessor([basicCatalog], (action: A2uiClientAction) => {
      // Inputs write to the surface's data model, not to the action context.
      const dataModel = processor.model.getSurface(action.surfaceId)?.dataModel.get("/");
      onActionRef.current?.({
        ...action,
        context: {
          ...action.context,
          roomId,
          messageId,
          ...(dataModel !== undefined ? { dataModel } : {}),
        },
      });
    });
    processorRef.current = processor;
    processedRef.current = [];
    setSurfaces([]);
    return () => processor.model.dispose();
  }, [messageId, roomId]);

  React.useEffect(() => {
    const processor = processorRef.current;
    if (!processor || payload.format !== "a2ui" || payload.version !== "v0.9") return;

    const previous = processedRef.current;
    const messages = payload.messages as A2uiMessage[];
    // Appended chunks reuse their prefix. A durable snapshot can replace it, even at the same length.
    const extendsPrevious = previous.length <= messages.length && previous.every((entry, index) => (
      sameJsonValue(entry, messages[index])
    ));
    if (extendsPrevious && messages.length === previous.length) return;
    if (!extendsPrevious) {
      for (const id of processor.model.surfacesMap.keys()) processor.model.deleteSurface(id);
    }

    try {
      for (const message of messages.slice(extendsPrevious ? previous.length : 0)) {
        // A client joining mid-stream can miss createSurface. Only the complete snapshot
        // can restore that surface. Keep rendering updates for other, available surfaces.
        const update = "updateComponents" in message ? message.updateComponents
          : "updateDataModel" in message ? message.updateDataModel : null;
        if (update && !processor.model.getSurface(update.surfaceId)) continue;
        // Bound form fields mutate the SDK data model. Keep the room payload immutable.
        processor.processMessages(["updateDataModel" in message ? structuredClone(message) : message]);
      }
      processedRef.current = messages;
      setSurfaces(Array.from(processor.model.surfacesMap.values()));
    } catch (error) {
      console.error("Failed to process A2UI messages:", error);
      for (const id of processor.model.surfacesMap.keys()) processor.model.deleteSurface(id);
      processedRef.current = [];
      setSurfaces([]);
    }
  }, [messageId, roomId, payload.format, payload.messages, payload.version]);

  if (payload.format !== "a2ui" || payload.version !== "v0.9") return null;

  const renderableSurfaces = surfaces.filter(surface => surface.componentsModel.get("root"));
  if (renderableSurfaces.length === 0) {
    return null;
  }

  return (
    <MarkdownContext.Provider value={renderA2UIMarkdown}>
      <div className="a2ui-renderer mt-2 flex max-w-full flex-col gap-2">
        {renderableSurfaces.map(surface => (
          <div key={surface.id} data-testid="a2ui-surface" data-surface-id={surface.id}>
            <A2uiSurface surface={surface} />
          </div>
        ))}
      </div>
    </MarkdownContext.Provider>
  );
};

export default A2UIRenderer;
