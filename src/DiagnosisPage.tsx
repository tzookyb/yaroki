import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react'
import {
  DIAGNOSIS_TEXT_MAX_LENGTH,
  MAX_DIAGNOSIS_CASE_PHOTOS,
} from '../shared/api'
import {
  addDiagnosisMessage,
  addDiagnosisPhoto,
  finishDiagnosis,
  getDiagnosis,
  photoUrl,
  requestDiagnosisReply,
  type DiagnosisCase,
} from './api'
import { resizePhoto } from './photo'

function DiagnosisPage({ plantId }: { plantId: string }) {
  // undefined while loading, null when there is no open case.
  const [current, setCurrent] = useState<DiagnosisCase | null>()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<'saving' | 'thinking' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const end = useRef<HTMLDivElement>(null)

  useEffect(() => {
    getDiagnosis(plantId).then(
      (loaded) => setCurrent(loaded.case),
      () => setError('לא הצלחנו לטעון את השיחה.'),
    )
  }, [plantId])

  const messageCount = current?.messages.length ?? 0
  useEffect(() => {
    if (messageCount > 1) {
      end.current?.scrollIntoView({ block: 'end' })
    }
  }, [messageCount, busy])

  async function think(call: typeof requestDiagnosisReply) {
    setBusy('thinking')
    setError(null)
    try {
      setCurrent(await call(plantId))
    } catch {
      setError('ה-AI לא ענה. ההודעות נשמרו, אפשר לנסות שוב.')
    } finally {
      setBusy(null)
    }
  }

  // Saves what the owner sent, then asks the AI to answer it.
  async function send(save: () => Promise<void>) {
    setBusy('saving')
    setError(null)
    try {
      await save()
    } catch {
      setError('לא הצלחנו לשמור. נסו שוב.')
      setBusy(null)
      return
    }
    await think(requestDiagnosisReply)
  }

  async function saveText(value: string) {
    setCurrent(await addDiagnosisMessage(plantId, value))
  }

  function handlePhoto(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0]
    // Clear it so that picking the same photo again still fires a change.
    event.target.value = ''
    if (!file) {
      return
    }
    send(async () => {
      setCurrent(await addDiagnosisPhoto(plantId, await resizePhoto(file)))
      // Text typed before the photo is sent along with it.
      if (text.trim()) {
        await saveText(text.trim())
        setText('')
      }
    })
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const value = text.trim()
    if (value) {
      send(async () => {
        await saveText(value)
        setText('')
      })
    }
  }

  const open = current?.status === 'open'
  const last = current?.messages.at(-1)
  const photoCount =
    current?.messages.filter((message) => message.photo_key).length ?? 0

  function photoButton(label: string, primary: boolean) {
    return (
      <label
        className={primary ? 'button' : 'button secondary'}
        aria-disabled={!!busy}
      >
        {label}
        <input
          className="visually-hidden"
          type="file"
          accept="image/*"
          capture="environment"
          disabled={!!busy}
          onChange={handlePhoto}
        />
      </label>
    )
  }

  return (
    <>
      <a href={`#/plants/${plantId}`} className="back-link">
        → חזרה לצמח
      </a>
      <div className="room-title">
        <h1>אבחון בעיה</h1>
        {open && (
          <button
            type="button"
            className="secondary"
            disabled={!!busy}
            onClick={() => think(finishDiagnosis)}
          >
            סיום
          </button>
        )}
      </div>

      {current === null && (
        <div className="diagnosis-start">
          <p>
            צלמו את הבעיה. ה-AI ישאל את מה שחסר לו, שאלה אחת בכל פעם, ואז יציע
            אבחון ומה לעשות.
          </p>
          <label>
            מה קורה לצמח? (לא חובה)
            <input
              value={text}
              maxLength={DIAGNOSIS_TEXT_MAX_LENGTH}
              onChange={(event) => setText(event.target.value)}
            />
          </label>
          {photoButton(busy ? 'שולחים…' : 'צילום הבעיה', true)}
        </div>
      )}

      {current && (
        <ul className="chat" aria-live="polite">
          {current.messages.map((message) => (
            <li key={message.id} className={`chat-${message.role}`}>
              {message.photo_key ? (
                <img src={photoUrl(message.photo_key)} alt="תמונה של הבעיה" />
              ) : (
                message.text
              )}
            </li>
          ))}
        </ul>
      )}

      {busy === 'thinking' && <p className="muted">ה-AI חושב…</p>}
      {error && <p role="alert">{error}</p>}

      {open && !busy && last?.role === 'owner' && (
        <button type="button" onClick={() => think(requestDiagnosisReply)}>
          לקבל תשובה
        </button>
      )}

      {open && (
        <div className="chat-input">
          {current.finishing && (
            <p className="muted">
              כדי לסכם חסרה עוד תשובה. לחיצה נוספת על „סיום” תסגור עם מה שיש.
            </p>
          )}
          {!busy && last?.role === 'ai' && last.options.length > 0 && (
            <div className="chat-options">
              {last.options.map((option) => (
                <button
                  key={option}
                  type="button"
                  className="secondary"
                  onClick={() => send(() => saveText(option))}
                >
                  {option}
                </button>
              ))}
            </div>
          )}
          <form className="inline-form" onSubmit={handleSubmit}>
            <input
              aria-label="הודעה"
              placeholder="כתבו תשובה"
              value={text}
              maxLength={DIAGNOSIS_TEXT_MAX_LENGTH}
              onChange={(event) => setText(event.target.value)}
            />
            <button type="submit" disabled={!!busy || !text.trim()}>
              שליחה
            </button>
          </form>
          {photoCount < MAX_DIAGNOSIS_CASE_PHOTOS &&
            photoButton('צירוף תמונה', !!last?.request_photo)}
        </div>
      )}

      {current?.status === 'closed' && (
        <section className="care-notes last-diagnosis">
          <strong>המקרה נסגר. סיכום:</strong>
          <p>{current.summary}</p>
        </section>
      )}
      <div ref={end} />
    </>
  )
}

export default DiagnosisPage
