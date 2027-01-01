import template from './emoji-image.json'

const MARKER = 'AAAACHRFWHR0ZQBk'
const SCAN = 'tern-md-emoji-scan'
const DURATIONS: ReadonlyArray<readonly [string, string]> = [
  ['MTAw', '1s'],
  ['MjAw', '2s'],
  ['MzAw', '3s'],
  ['NDAw', '4s'],
  ['NjAw', '6s'],
  ['ODAw', '8s'],
]

const title = template.slice(template.indexOf('](') + 2, template.indexOf('{src}')) + 'data:image/png;base64,'

const span = (marker: string) =>
  `span.md-img[aria-label^=":"][aria-label$=":"][title^="${title}"][title*="${marker}"]`

export function motionStyle(): string {
  const frame = `${span(MARKER)} > .md-img-frame`
  const keyframes = Array.from({ length: 64 }, (_, i) => {
    const x = -20 * (i % 8)
    const y = -20 * Math.floor(i / 8)
    return `  ${(i * 100) / 64}% { transform: translate(${x}px, ${y}px); }`
  }).join('\n')
  const durations = DURATIONS.map(
    ([digits, seconds]) =>
      `${span(MARKER + digits)} > .md-img-frame { animation: ${SCAN} ${seconds} steps(1, end) infinite; }`,
  ).join('\n')
  return `${span(MARKER)} {
  display: inline-block;
  width: 20px;
  height: 20px;
  max-width: none;
  padding: 0;
  overflow: hidden;
  pointer-events: none;
  line-height: 0;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
}
${frame} {
  display: block;
  width: 160px;
  height: 160px;
  max-width: none;
  pointer-events: none;
  border-radius: 0;
  background: transparent;
  box-shadow: none;
  filter: none;
}
${durations}
@keyframes ${SCAN} {
${keyframes}
}
@media (prefers-reduced-motion: reduce) {
  ${frame} {
    animation: none;
    transform: none;
  }
}
`
}
