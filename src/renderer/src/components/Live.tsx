import './live.css'

/**
 * What is happening right now: words that hold still, and roll over to the
 * next ones when they change. With no moving icon beside them, `dots` hop
 * behind them to show that it goes on.
 */
export function Live({
  className,
  dots = false,
  children
}: {
  className?: string
  dots?: boolean
  children: string
}): React.JSX.Element {
  return (
    <span className={`live${className ? ` ${className}` : ''}`}>
      <span key={children} className="live-words">
        {children}
      </span>
      {dots && (
        <span className="live-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
      )}
    </span>
  )
}
