import { useEffect, useId, useState } from 'react'
import {
  PROVIDER_PRESETS,
  type CustomProvider,
  type CustomProviderCheck,
  type ProviderApi,
  type ProviderToolMode
} from '../../../shared/types'
import { errorMessage } from '../lib/errors'
import { PlusIcon } from './icons'
import { providerLogo } from './model-picker/makers'
import { InlineLogo } from './model-picker/ModelLogo'
import { RowMenu } from './RowMenu'
import { SettingCard, Step, Steps } from './SettingsRow'

const API_NAMES: Record<ProviderApi, string> = {
  chat: 'Chat Completions',
  responses: 'Responses',
  messages: 'Anthropic Messages'
}

/**
 * The providers the Custom providers agent runs on: any API that speaks one of
 * the three formats, added, changed and removed here. Each row says how many
 * models the provider lists, or why it could not list them. Settings calls
 * them brains; the button under them opens the form for a new one.
 */
export function ProvidersBody({
  adding,
  onAdded,
  onChange
}: {
  /** The form for a new provider is open. */
  adding: boolean
  /** The new provider is saved, or its form was left. */
  onAdded: () => void
  onChange: () => void
}): React.JSX.Element {
  const [providers, setProviders] = useState<CustomProvider[]>()
  /** Each provider's last check; undefined while it runs. */
  const [checks, setChecks] = useState<Record<string, CustomProviderCheck | undefined>>({})
  /** The provider being changed. */
  const [editing, setEditing] = useState<CustomProvider>()

  function check(id: string): void {
    setChecks((c) => ({ ...c, [id]: undefined }))
    window.api.providers.check(id).then((result) => setChecks((c) => ({ ...c, [id]: result })))
  }

  useEffect(() => {
    window.api.providers.list().then((list) => {
      setProviders(list)
      for (const provider of list) check(provider.id)
    })
  }, [])

  function saved(provider: CustomProvider): void {
    setProviders((list = []) =>
      list.some((p) => p.id === provider.id)
        ? list.map((p) => (p.id === provider.id ? provider : p))
        : [...list, provider]
    )
    setEditing(undefined)
    onAdded()
    check(provider.id)
    onChange()
  }

  async function remove(id: string): Promise<void> {
    await window.api.providers.remove(id)
    setProviders((list = []) => list.filter((p) => p.id !== id))
    if (editing?.id === id) setEditing(undefined)
    onChange()
  }

  return (
    <>
      {providers?.map((provider) =>
        editing?.id === provider.id ? (
          <ProviderForm
            key={provider.id}
            provider={provider}
            onSaved={saved}
            onCancel={() => setEditing(undefined)}
          />
        ) : (
          <ProviderRow
            key={provider.id}
            provider={provider}
            check={checks[provider.id]}
            onEdit={() => setEditing(provider)}
            onCheck={() => check(provider.id)}
            onRemove={() => remove(provider.id)}
          />
        )
      )}
      {adding && <ProviderForm onSaved={saved} onCancel={onAdded} />}
    </>
  )
}

function ProviderRow({
  provider,
  check,
  onEdit,
  onCheck,
  onRemove
}: {
  provider: CustomProvider
  check: CustomProviderCheck | undefined
  onEdit: () => void
  onCheck: () => void
  onRemove: () => void
}): React.JSX.Element {
  return (
    <SettingCard
      mark={<ProviderMark name={provider.name} />}
      tone={check?.error ? 'missing' : undefined}
      name={provider.name}
      note={
        !check
          ? 'Asking what it knows…'
          : (check.error ?? `${check.models} model${check.models === 1 ? '' : 's'} to pick from`)
      }
    >
      <RowMenu
        label={`${provider.name} options`}
        items={[
          { name: 'Change', onSelect: onEdit },
          { name: 'Ask for its models again', onSelect: onCheck },
          { name: 'Remove', danger: true, onSelect: onRemove }
        ]}
      />
    </SettingCard>
  )
}

/** A provider's logo, or its first letter. */
function ProviderMark({ name }: { name: string }): React.JSX.Element {
  const logo = providerLogo(name)
  return logo ? (
    <InlineLogo svg={logo} className="provider-logo" />
  ) : (
    <b>{[...name][0]?.toUpperCase() ?? '?'}</b>
  )
}

/** "Name: value" per line, as the headers field shows them. */
const headerLines = (headers: Record<string, string>): string =>
  Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}`)
    .join('\n')

function parseHeaders(text: string): Record<string, string> {
  const headers: Record<string, string> = {}
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    const colon = line.indexOf(':')
    if (colon <= 0) throw new Error(`Write each header as "Name: value" ("${line.trim()}").`)
    headers[line.slice(0, colon).trim()] = line.slice(colon + 1).trim()
  }
  return headers
}

/** What is picked for a provider the presets do not have. */
const OTHER = 'Another one'

/**
 * Adds a provider in steps: who it is from, then its key. A provider of the
 * user's own is asked its name and address too; the rest is under Fine tuning.
 */
function ProviderForm({
  provider,
  onSaved,
  onCancel
}: {
  /** The provider to change; unset to add one. */
  provider?: CustomProvider
  onSaved: (provider: CustomProvider) => void
  onCancel: () => void
}): React.JSX.Element {
  /** Who it is from: a preset's name, or OTHER for the user's own. */
  const [preset, setPreset] = useState(provider ? OTHER : '')
  const [name, setName] = useState(provider?.name ?? '')
  const [api, setApi] = useState<ProviderApi>(provider?.api ?? 'chat')
  const [toolMode, setToolMode] = useState<ProviderToolMode>(provider?.toolMode ?? 'standard')
  const [contextLimit, setContextLimit] = useState(provider?.contextLimit?.toString() ?? '')
  const toolModeLabel = useId()
  const [baseURL, setBaseURL] = useState(provider?.baseURL ?? '')
  const [key, setKey] = useState('')
  /** Set when the user removes the saved key. */
  const [keyRemoved, setKeyRemoved] = useState(false)
  const [headers, setHeaders] = useState(headerLines(provider?.headers ?? {}))
  const [models, setModels] = useState(provider?.models.join('\n') ?? '')
  const [error, setError] = useState<string>()
  const [saving, setSaving] = useState(false)
  const keyless = PROVIDER_PRESETS.find((p) => p.name === preset)?.keyless
  const savedKey = provider?.keyHint && !keyRemoved ? provider.keyHint : undefined

  function choosePreset(value: string): void {
    const chosen = PROVIDER_PRESETS.find((p) => p.name === value)
    setPreset(value)
    setName(chosen?.name ?? '')
    setApi(chosen?.api ?? 'chat')
    setBaseURL(chosen?.baseURL ?? '')
    // A key belongs to who it was pasted for.
    setKey('')
  }

  async function submit(): Promise<void> {
    setError(undefined)
    setSaving(true)
    try {
      onSaved(
        await window.api.providers.save({
          id: provider?.id,
          name,
          api,
          baseURL,
          headers: parseHeaders(headers),
          models: models.split('\n'),
          toolMode,
          contextLimit:
            toolMode === 'minimal'
              ? contextLimit.trim()
                ? Number(contextLimit)
                : null
              : undefined,
          // Empty keeps the saved key.
          apiKey: key.trim() ? key : keyRemoved ? null : undefined
        })
      )
    } catch (e) {
      setError(errorMessage(e))
      setSaving(false)
    }
  }

  return (
    <form
      className="provider-form"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        // Handled: cancelling the form must not also close the sheet.
        e.preventDefault()
        onCancel()
      }}
    >
      <Steps>
        {!provider && (
          <Step title="Who is it from?">
            <div className="provider-picks">
              {[...PROVIDER_PRESETS.map((p) => p.name), OTHER].map((value) => (
                <button
                  key={value}
                  type="button"
                  className="provider-pick"
                  aria-pressed={preset === value}
                  onClick={() => choosePreset(value)}
                >
                  <span className="setting-mark" aria-hidden="true">
                    {value === OTHER ? <PlusIcon /> : <ProviderMark name={value} />}
                  </span>
                  {value}
                </button>
              ))}
            </div>
          </Step>
        )}
        {preset === OTHER && (
          <Step title="What is it called, and where is it?">
            <input
              className="setting-input"
              aria-label="Name"
              value={name}
              placeholder="Its name"
              onChange={(e) => setName(e.target.value)}
            />
            <input
              className="setting-input"
              aria-label="Base URL"
              value={baseURL}
              placeholder={api === 'messages' ? 'https://api.anthropic.com/v1' : 'https://…/v1'}
              spellCheck={false}
              onChange={(e) => setBaseURL(e.target.value)}
            />
          </Step>
        )}
        {preset &&
          (keyless ? (
            <Step
              title="No key needed"
              note={`It runs on this computer. Open ${preset} and you are set.`}
            />
          ) : (
            <Step title="Paste its key">
              <div className="setting-form">
                <input
                  type="password"
                  aria-label="API key"
                  value={key}
                  placeholder={
                    savedKey ? `Saved, ends in ${savedKey}` : 'Leave empty if it takes none'
                  }
                  spellCheck={false}
                  autoComplete="off"
                  onChange={(e) => setKey(e.target.value)}
                />
                {savedKey && (
                  <button
                    type="button"
                    className="setting-btn danger"
                    onClick={() => setKeyRemoved(true)}
                  >
                    Remove
                  </button>
                )}
              </div>
            </Step>
          ))}
      </Steps>
      {preset && (
        <details className="provider-more">
          <summary>Fine tuning</summary>
          <div className="provider-field">
            <span>The language it speaks</span>
            <div className="segmented">
              {(Object.keys(API_NAMES) as ProviderApi[]).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={api === value ? 'on' : ''}
                  aria-pressed={api === value}
                  onClick={() => setApi(value)}
                >
                  {API_NAMES[value]}
                </button>
              ))}
            </div>
          </div>
          <label className="provider-field">
            <span>Headers</span>
            <textarea
              rows={2}
              value={headers}
              placeholder="One per line, as Name: value"
              spellCheck={false}
              onChange={(e) => setHeaders(e.target.value)}
            />
          </label>
          <label className="provider-field">
            <span>Models</span>
            <textarea
              rows={3}
              value={models}
              placeholder="Model ids, one per line. Leave empty to list the provider's models."
              spellCheck={false}
              onChange={(e) => setModels(e.target.value)}
            />
          </label>
          <div className="provider-field">
            <span id={toolModeLabel}>What it gets to work with</span>
            <div className="segmented" role="group" aria-labelledby={toolModeLabel}>
              {(['standard', 'minimal'] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={toolMode === value ? 'on' : ''}
                  aria-pressed={toolMode === value}
                  onClick={() => setToolMode(value)}
                >
                  {value === 'standard' ? 'Standard' : 'Minimal'}
                </button>
              ))}
            </div>
            <span className="provider-hint">
              {toolMode === 'minimal'
                ? 'Bash and essential browser tools with a shorter prompt for local models.'
                : 'The usual Barebone tool set.'}
              {' Applies to new chats.'}
            </span>
          </div>
          {toolMode === 'minimal' && (
            <label className="provider-field">
              <span>Context limit (tokens)</span>
              <input
                type="number"
                min={1024}
                step={1}
                value={contextLimit}
                placeholder="Optional, e.g. 32768"
                onChange={(e) => setContextLimit(e.target.value)}
              />
              <span className="provider-hint">
                Start a fresh session in the same chat before this limit. Earlier turns remain
                available in the saved transcript.
              </span>
            </label>
          )}
        </details>
      )}
      {error && <div className="msg-error">{error}</div>}
      <div className="setting-ends">
        <button type="button" className="setting-btn" onClick={onCancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="setting-btn go"
          disabled={saving || !name.trim() || !baseURL.trim()}
        >
          {provider ? 'Save' : 'Add'}
        </button>
      </div>
    </form>
  )
}
