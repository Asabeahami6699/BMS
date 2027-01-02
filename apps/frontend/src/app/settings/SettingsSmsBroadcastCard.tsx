import { useEffect, useMemo, useState } from "react";
import {
  SMS_BROADCAST_MAX_LENGTH,
  SMS_BROADCAST_NAME_TOKEN,
  SMS_BROADCAST_TOPICS,
  personalizeSmsBroadcastBody,
  smsBroadcastTopicLabel,
  type SmsBroadcastTopic
} from "@bms/shared";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { useToast } from "../../components/Toast";
import { useSmsBroadcastStore } from "../stores/smsBroadcastStore";

export function SettingsSmsBroadcastCard() {
  const { showToast } = useToast();
  const desk = useSmsBroadcastStore((s) => s.desk);
  const loading = useSmsBroadcastStore((s) => s.loading);
  const saving = useSmsBroadcastStore((s) => s.saving);
  const sending = useSmsBroadcastStore((s) => s.sending);
  const error = useSmsBroadcastStore((s) => s.error);
  const hydrate = useSmsBroadcastStore((s) => s.hydrate);
  const startLiveSync = useSmsBroadcastStore((s) => s.startLiveSync);
  const stopLiveSync = useSmsBroadcastStore((s) => s.stopLiveSync);
  const saveTemplate = useSmsBroadcastStore((s) => s.saveTemplate);
  const send = useSmsBroadcastStore((s) => s.send);

  const [topic, setTopic] = useState<SmsBroadcastTopic>("emergency");
  const [draft, setDraft] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);

  useEffect(() => {
    hydrate();
    startLiveSync();
    return () => stopLiveSync();
  }, [hydrate, startLiveSync, stopLiveSync]);

  const selected = useMemo(
    () => desk?.templates.find((row) => row.topic === topic) ?? null,
    [desk?.templates, topic]
  );

  useEffect(() => {
    if (selected) {
      setDraft(selected.body);
    }
  }, [selected?.body, selected?.topic]);

  useEffect(() => {
    if (error) {
      showToast(error, "error");
    }
  }, [error, showToast]);

  const recipientCount = desk?.recipientCount ?? 0;
  const dirty = Boolean(selected && draft.trim() !== selected.body);
  const usesName = draft.includes(SMS_BROADCAST_NAME_TOKEN);
  const preview = usesName ? personalizeSmsBroadcastBody(draft.trim(), "Ama Mensah") : "";

  return (
    <article className="card notifications-channel-card notifications-broadcast">
      <div className="notifications-channel-card__head">
        <div>
          <h3>Message all customers</h3>
          <p className="muted">
            Send one SMS to every customer phone for an emergency, festive day, or company anniversary.
            Keep {SMS_BROADCAST_NAME_TOKEN} in the message to greet each customer by first name.
            Only the admin can edit and send these messages.
          </p>
        </div>
        <span className="status-pill status-pill--active">Admin only</span>
      </div>

      {loading && !desk ? (
        <p className="muted">Loading templates…</p>
      ) : (
        <div className="notifications-channel-card__body">
          <div className="notifications-broadcast__topics" role="tablist" aria-label="Message topic">
            {SMS_BROADCAST_TOPICS.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={topic === item.id}
                className={topic === item.id ? "is-active" : undefined}
                onClick={() => setTopic(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <label className="field">
            <span>{smsBroadcastTopicLabel(topic)} message</span>
            <textarea
              rows={5}
              maxLength={SMS_BROADCAST_MAX_LENGTH}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
          </label>
          <p className="muted notifications-field-hint">
            {draft.trim().length}/{SMS_BROADCAST_MAX_LENGTH} characters · {recipientCount} customer phone
            {recipientCount === 1 ? "" : "s"} will receive this SMS
            {usesName ? ` · ${SMS_BROADCAST_NAME_TOKEN} becomes each customer’s first name` : ""}
          </p>
          {preview ? <p className="muted notifications-broadcast__preview">Preview: {preview}</p> : null}

          {desk?.lastSend ? (
            <p className="muted">
              Last send: {smsBroadcastTopicLabel(desk.lastSend.topic)} · {desk.lastSend.sentCount} sent
              {desk.lastSend.failedCount ? ` · ${desk.lastSend.failedCount} failed` : ""}
            </p>
          ) : null}

          <div className="notifications-card-actions">
            <button
              type="button"
              className="button secondary"
              disabled={saving || sending || !draft.trim() || !dirty}
              onClick={() => {
                void saveTemplate(topic, draft.trim())
                  .then(() => showToast("Template saved", "success"))
                  .catch(() => undefined);
              }}
            >
              {saving ? "Saving…" : "Save template"}
            </button>
            <button
              type="button"
              className="button"
              disabled={saving || sending || !draft.trim() || recipientCount === 0}
              onClick={() => setConfirmOpen(true)}
            >
              {sending ? "Sending…" : "Send to all customers"}
            </button>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmOpen}
        title="Send to all customers?"
        message={`This will send the ${smsBroadcastTopicLabel(topic)} SMS to ${recipientCount} customer phone${
          recipientCount === 1 ? "" : "s"
        } now.${usesName ? ` Each phone will get the customer’s first name in place of ${SMS_BROADCAST_NAME_TOKEN}.` : ""}`}
        confirmLabel="Send now"
        loading={sending}
        onCancel={() => setConfirmOpen(false)}
        onConfirm={() => {
          void send(topic, draft.trim())
            .then((result) => {
              setConfirmOpen(false);
              showToast(
                `Sent to ${result.sentCount} phone${result.sentCount === 1 ? "" : "s"}${
                  result.failedCount ? `, ${result.failedCount} failed` : ""
                }`,
                result.failedCount ? "error" : "success"
              );
            })
            .catch(() => undefined);
        }}
      />
    </article>
  );
}
