import template from '../src/emoji-image.json'

export function image(token: string, src: string) {
  return template.replace('{token}', token).replace('{src}', src)
}
