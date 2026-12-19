"use client";

import { useEffect, useState } from "react";
import { Modal, Tez } from "@/components/ui";
import { api } from "@/lib/api";
import type { Collection, Item } from "@/lib/data";
import { useStore } from "@/lib/store";
import { invalidate } from "@/lib/use-api";

/** Set a price alert on a collection's floor, or on one item. */
export default function AlertModal({ open, onClose, c, item }: { open: boolean; onClose: () => void; c: Collection; item?: Item }) {
  const { toast } = useStore();
  const now = item?.price ?? c.floor;
  const [price, setPrice] = useState("");
  const [above, setAbove] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setPrice(now ? String(+(now * 0.9).toFixed(2)) : "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const v = parseFloat(price) || 0;
  const save = async () => {
    setBusy(true);
    try {
      await api.alertAdd({ kind: item ? "price_below" : above ? "floor_above" : "floor_below", slug: c.slug, tokenId: item?.id, price: v });
      invalidate("/v1/me/alerts");
      toast({ title: "Alert set", body: `You will hear once when ${item ? item.name : `the floor of ${c.name}`} is at ${v} XTZ or ${above && !item ? "more" : "less"}.`, tone: "ok" });
      onClose();
    } catch (err) {
      toast({ title: "Alert not set", body: err instanceof Error ? err.message : undefined, tone: "warn" });
    }
    setBusy(false);
  };
  return (
    <Modal open={open} onClose={onClose} title="Price alert">
      <p className="text-sm text-muted -mt-1 mb-4">
        {item ? item.name : `Floor of ${c.name}`}, now {now ? <Tez v={now} className="text-fg" /> : "not for sale"}
      </p>
      {!item && (
        <div className="grid grid-cols-2 gap-2 mb-4">
          <button className="chip justify-center" data-on={!above} onClick={() => setAbove(false)}>Falls to</button>
          <button className="chip justify-center" data-on={above} onClick={() => setAbove(true)}>Rises to</button>
        </div>
      )}
      <div className="relative">
        <input className="input h-12 text-lg pr-16 num" inputMode="decimal" aria-label="Alert price in tez" value={price} onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ""))} />
        <span className="absolute right-4 top-1/2 -translate-y-1/2 text-muted text-sm">XTZ</span>
      </div>
      <button className="btn btn-primary w-full h-12 mt-5" disabled={busy || v <= 0} onClick={save}>Set alert</button>
    </Modal>
  );
}
