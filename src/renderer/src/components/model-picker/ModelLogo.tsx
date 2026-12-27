import { useId } from 'react'
import { AgentLogo } from './AgentLogo'
import { makerLogo, servedElsewhere, type LogoModel } from './makers'

/**
 * A logo's SVG in the page, for it to take the text's color. Each copy has IDs
 * of its own: its gradients would else come from the first copy, and draw
 * nothing while that one is hidden.
 */
export function InlineLogo({
  svg,
  className,
  size
}: {
  svg: string
  className: string
  size?: number
}): React.JSX.Element {
  const id = useId()
  return (
    <span
      className={className}
      style={{ fontSize: size }}
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: svg.replaceAll('_R_0_', id) }}
    />
  )
}

/** The logo of the model's maker, else of who serves it. */
export function ModelLogo({ model, size }: { model: LogoModel; size: number }): React.JSX.Element {
  const logo = makerLogo(model)
  if (!logo) return <AgentLogo agent={model.agent} size={size} />
  return <InlineLogo svg={logo} className="model-logo" size={size} />
}

/** The model's logo on a tile, and on its corner who serves it. */
export function ModelTile({
  model,
  size,
  served = true
}: {
  model: LogoModel
  size: number
  /** Show who serves it, where the list does not say. */
  served?: boolean
}): React.JSX.Element {
  return (
    <span className="model-tile">
      <ModelLogo model={model} size={size} />
      {served && servedElsewhere(model) && (
        <span className="model-served">
          <AgentLogo agent={model.agent} size={14} />
        </span>
      )}
    </span>
  )
}
