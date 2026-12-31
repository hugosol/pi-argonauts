import { generate, parse, walk } from 'css-tree'

// Only the four paint nodes and their pseudo-elements are addressable. Re-emit the
// parsed tree rather than trusting browser error recovery on the original source.
const target = /^(?:\.background(?:[ >]\.layer)?|\.layer)(?::nth-child\([123]\))?(?:::(?:before|after))?$/
const frame = /^(?:from|to|(?:100|\d{1,2})(?:\.\d+)?%)$/
const paints = /^(?:content|position|display|inset|top|right|bottom|left|width|height|aspect-ratio|margin|padding|box-sizing|background(?:-(?:color|image|position|size|repeat|clip|origin|blend-mode))?|color|border(?:-(?:width|color|style|radius))?|box-shadow|opacity|mix-blend-mode|filter|clip-path|transform(?:-origin)?|translate|rotate|scale|animation(?:-(?:name|duration|timing-function|delay|iteration-count|direction|fill-mode))?)$/
const functions = /^(?:(?:repeating-)?(?:linear|radial|conic)-gradient|rgba?|hsla?|hwb|oklch|oklab|color-mix|calc|min|max|clamp|blur|brightness|contrast|grayscale|saturate|hue-rotate|drop-shadow|inset|circle|ellipse|polygon|(?:translate|rotate|skew|scale)(?:X|Y|Z|3d)?|matrix|cubic-bezier|steps|linear)$/i

export function backgroundCss(source: string): string {
  const invalid = () => { throw new Error('背景只允许绘制样式与关键帧，不支持图片、外部资源或其他选择器。') }
  if (source.includes('\\')) invalid()
  const sheet = parse(source, { onParseError: invalid })
  let hasPaint = false
  walk(sheet, function (node) {
    switch (node.type) {
      case 'Atrule':
        if (this.atrule || this.rule || node.name !== 'keyframes' || !node.block || !node.prelude ||
          !/^[a-zA-Z][\w-]*$/.test(generate(node.prelude))) invalid()
        break
      case 'Rule': {
        if (this.rule || node.prelude.type !== 'SelectorList') return invalid()
        const pattern = this.atrule ? frame : target
        node.prelude.children.forEach(selector => { if (!pattern.test(generate(selector))) invalid() })
        break
      }
      case 'Declaration':
        if (!this.rule || node.important || !paints.test(node.property)) invalid()
        if (node.property === 'content' && !/^(?:""|none)$/.test(generate(node.value))) invalid()
        if (node.property === 'position' && !/^(?:absolute|relative)$/.test(generate(node.value))) invalid()
        if (!this.atrule) hasPaint = true
        break
      case 'Function': if (!functions.test(node.name)) invalid(); break
      case 'String': if (node.value !== '') invalid(); break
      case 'Url': case 'Raw': invalid()
    }
  })
  if (!hasPaint) invalid()
  return generate(sheet)
}
