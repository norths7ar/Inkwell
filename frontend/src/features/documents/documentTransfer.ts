import { useEffect, useState, type DragEvent } from "react";

const documentType = "application/x-inkwell-document";
const handType = "application/x-inkwell-hand-document";

export function setDocumentDrag(transfer: DataTransfer, key: string, fromHand = false) {
  transfer.effectAllowed = "copyMove";
  transfer.setData(documentType, key);
  if (fromHand) transfer.setData(handType, "");
}

export function hasDocumentDrag(transfer: DataTransfer) {
  return transfer.types.includes(documentType);
}

export function isHandDrag(transfer: DataTransfer) {
  return transfer.types.includes(handType);
}

export function draggedDocument(transfer: DataTransfer) {
  return transfer.getData(documentType);
}

export function dragStayedInside(event: DragEvent) {
  return event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget);
}

export function useManuscriptDrop(open: (key: string) => void) {
  const [over, setOver] = useState(false);
  useEffect(() => {
    const clear = () => setOver(false);
    window.addEventListener("dragend", clear, true);
    window.addEventListener("drop", clear, true);
    return () => {
      window.removeEventListener("dragend", clear, true);
      window.removeEventListener("drop", clear, true);
    };
  }, []);
  return {
    "data-hand-over": over || undefined,
    onDragOverCapture(event: DragEvent<HTMLDivElement>) {
      if (!hasDocumentDrag(event.dataTransfer)) return;
      if (event.target instanceof Element && event.target.closest("[data-document-tab-drop]")) {
        setOver(false);
        return;
      }
      // Internal document drags must never reach CodeMirror's text drop handlers.
      event.preventDefault();
      event.stopPropagation();
      const fromHand = isHandDrag(event.dataTransfer);
      event.dataTransfer.dropEffect = fromHand ? "copy" : "none";
      setOver(fromHand);
    },
    onDragLeave(event: DragEvent<HTMLDivElement>) {
      if (!dragStayedInside(event)) setOver(false);
    },
    onDropCapture(event: DragEvent<HTMLDivElement>) {
      if (!hasDocumentDrag(event.dataTransfer)) return;
      setOver(false);
      if (event.target instanceof Element && event.target.closest("[data-document-tab-drop]"))
        return;
      event.preventDefault();
      event.stopPropagation();
      if (isHandDrag(event.dataTransfer)) open(draggedDocument(event.dataTransfer));
    },
  };
}
