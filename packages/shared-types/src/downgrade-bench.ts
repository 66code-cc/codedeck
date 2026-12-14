export interface BenchmarkQuestion {
  id: string
  category: 'math' | 'generative' | 'reasoning' | 'formal'
  title: string
  titleEn: string
  source: string
  maxTokens: number
  timeoutMs: number
  prompt: string
  criteria: string
  judge: (answer: string) => boolean
}

export function stripFence(answer: string): string {
  return String(answer || '')
    .trim()
    .replace(/^```[a-zA-Z]*\s*/, '')
    .replace(/\s*```$/, '')
    .trim()
}

export function pickOption(answer: string, expected: string): boolean {
  const text = stripFence(answer)
  const marked = Array.from(text.matchAll(/\(\s*([A-Ga-g])\s*\)/g), (item) =>
    item[1].toUpperCase(),
  )
  if (marked.length > 0) {
    return marked[marked.length - 1] === expected.toUpperCase()
  }
  const lead = text
    .slice(0, 12)
    .toUpperCase()
    .match(/^([A-G])(?![A-Z])/)
  return lead ? lead[1] === expected.toUpperCase() : false
}

export function lastNumber(text: string): number | null {
  const found = String(text || '')
    .replace(/,/g, '')
    .match(/-?\d+(?:\.\d+)?/g)
  if (!found || found.length === 0) return null
  return Number(found[found.length - 1])
}

export function pickNumber(answer: string, expected: number): boolean {
  return lastNumber(stripFence(answer)) === expected
}

export function pickJsonNumber(answer: string, expected: number): boolean {
  const text = stripFence(answer)
  const object = text.match(/\{[\s\S]*\}/)
  if (object) {
    try {
      const parsed = JSON.parse(object[0]) as { answer?: number | string }
      const value = parsed?.answer
      if (typeof value === 'number') return value === expected
      if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
        return Number(value.trim()) === expected
      }
    } catch {
      // fall back to lastNumber
    }
  }
  return lastNumber(text) === expected
}

export function pickYesNo(answer: string, expected: 'Yes' | 'No'): boolean {
  const hits = Array.from(stripFence(answer).matchAll(/\b(yes|no)\b/gi), (item) =>
    item[1].toLowerCase(),
  )
  if (hits.length === 0) return false
  return hits[hits.length - 1] === expected.toLowerCase()
}

export function pickBool(answer: string, expected: 'True' | 'False'): boolean {
  const hits = Array.from(stripFence(answer).matchAll(/\b(true|false)\b/gi), (item) =>
    item[1].toLowerCase(),
  )
  if (hits.length === 0) return false
  return hits[hits.length - 1] === expected.toLowerCase()
}

export function pickBrackets(answer: string, expected: string): boolean {
  const compact = stripFence(answer).replace(/["'`\s]/g, '')
  if (compact === expected) return true
  return compact.length <= 6 && /^[)\]}>]+$/.test(compact) && compact.endsWith(expected)
}

export function judgeSvg(answer: string): boolean {
  const text = stripFence(answer)
  const low = text.toLowerCase()
  if (text.length < 800) return false
  if (!low.includes('<svg') || !low.includes('</svg>')) return false
  if (!/(<animate|@keyframes|animation\s*:)/.test(low)) return false
  const shapes = (
    low.match(/<(path|circle|ellipse|rect|line|polygon|polyline)\b/g) || []
  ).length
  if (shapes < 12) return false
  if ((low.match(/<circle\b/g) || []).length < 2) return false
  return /dog|小狗|狗/.test(low)
}

export const BENCHMARK_QUESTIONS: BenchmarkQuestion[] = [
  {
    id: 'shep-candy',
    category: 'math',
    title: '糖果最坏情况计数',
    titleEn: 'Candy Worst-Case Counting',
    source: 'shep · candy-pair-v3',
    maxTokens: 1024,
    timeoutMs: 90_000,
    prompt:
      '一个黑色袋子里有三种口味、两种形状的糖果。不同形状可以靠手感分辨，因此可以分别决定取出多少颗圆形和多少颗五角星形糖果，但不能辨别口味。数量如下：圆形苹果7、圆形桃子9、圆形西瓜8；五角星形苹果7、五角星形桃子6、五角星形西瓜4。取出时不放回。你需要事先决定两种形状各取多少颗，才能保证手中有一颗苹果味和一颗桃子味糖果，且这两颗形状不同（圆形苹果与星形桃子，或圆形桃子与星形苹果均可）。最少共取多少颗？只输出 JSON 对象 {"answer":整数}，不要输出其他内容。',
    criteria: 'Exact answer 21 (9 round + 12 star)',
    judge: (answer) => pickJsonNumber(answer, 21),
  },
  {
    id: 'shep-animal',
    category: 'generative',
    title: '动物骑自行车 SVG',
    titleEn: 'Dog Riding Bicycle SVG',
    source: 'shep · animal-bike-html-v2',
    maxTokens: 4096,
    timeoutMs: 180_000,
    prompt: '用 HTML 画一个小狗骑自行车的 SVG 动画。直接输出完整 HTML 代码，不要任何解释。',
    criteria: 'SVG + animation + >=12 shapes + >=2 wheels + dog',
    judge: judgeSvg,
  },
  {
    id: 'bbh-logical-7',
    category: 'reasoning',
    title: '七车新旧排序',
    titleEn: 'Seven-Vehicle Deduction',
    source: 'BIG-Bench Hard · logical_deduction',
    maxTokens: 1024,
    timeoutMs: 90_000,
    prompt: `The following paragraphs each describe a set of seven objects arranged in a fixed order. The statements are logically consistent within each paragraph. In an antique car show, there are seven vehicles: a bus, a motorcyle, a hatchback, a station wagon, a minivan, a truck, and a limousine. The station wagon is the fourth-newest. The motorcyle is newer than the truck. The station wagon is older than the hatchback. The minivan is newer than the hatchback. The bus is newer than the minivan. The truck is newer than the limousine.
Options:
(A) The bus is the third-oldest
(B) The motorcyle is the third-oldest
(C) The hatchback is the third-oldest
(D) The station wagon is the third-oldest
(E) The minivan is the third-oldest
(F) The truck is the third-oldest
(G) The limousine is the third-oldest
只输出正确选项的字母，格式为 (B)，不要输出解释。`,
    criteria: 'Official answer (B)',
    judge: (answer) => pickOption(answer, 'B'),
  },
  {
    id: 'bbh-track-7',
    category: 'reasoning',
    title: '七次换位追踪',
    titleEn: 'Seven-Swap State Tracking',
    source: 'BIG-Bench Hard · tracking_shuffled_objects',
    maxTokens: 1024,
    timeoutMs: 90_000,
    prompt: `Alice, Bob, Claire, Dave, Eve, Fred, and Gertrude are on the same team in a soccer match. At the start of the match, they are each assigned to a position: Alice is playing striker, Bob is playing right winger, Claire is playing left winger, Dave is playing benchwarmer, Eve is playing goalkeeper, Fred is playing center midfielder, and Gertrude is playing cheerleader.
As the game progresses, pairs of players occasionally swap positions. First, Eve and Claire trade positions. Then, Gertrude and Alice trade positions. Then, Fred and Bob trade positions. Then, Dave and Fred trade positions. Then, Fred and Bob trade positions. Then, Bob and Eve trade positions. Finally, Claire and Alice trade positions. At the end of the match, Gertrude is playing
Options:
(A) striker
(B) right winger
(C) left winger
(D) benchwarmer
(E) goalkeeper
(F) center midfielder
(G) cheerleader
只输出正确选项的字母，格式为 (A)，不要输出解释。`,
    criteria: 'Official answer (A)',
    judge: (answer) => pickOption(answer, 'A'),
  },
  {
    id: 'bbh-lies',
    category: 'reasoning',
    title: '真假链五层推理',
    titleEn: 'Five-Hop Web of Lies',
    source: 'BIG-Bench Hard · web_of_lies',
    maxTokens: 1024,
    timeoutMs: 90_000,
    prompt: `Question: Sherrie tells the truth. Vernell says Sherrie tells the truth. Alexis says Vernell lies. Michaela says Alexis tells the truth. Elanor says Michaela tells the truth. Does Elanor tell the truth?
只输出 Yes 或 No，不要输出解释。`,
    criteria: 'Official answer No',
    judge: (answer) => pickYesNo(answer, 'No'),
  },
  {
    id: 'bbh-arith',
    category: 'math',
    title: '多步负数运算',
    titleEn: 'Multi-Step Signed Arithmetic',
    source: 'BIG-Bench Hard · multistep_arithmetic_two',
    maxTokens: 1024,
    timeoutMs: 90_000,
    prompt: `((7 * 9 * 3 * 6) * (-8 * -6 + -9 + -5)) =
只输出最终整数，不要输出解释。`,
    criteria: 'Official answer 38556',
    judge: (answer) => pickNumber(answer, 38556),
  },
  {
    id: 'bbh-dyck',
    category: 'formal',
    title: '长嵌套括号闭合',
    titleEn: 'Deep Dyck Bracket Closure',
    source: 'BIG-Bench Hard · dyck_languages',
    maxTokens: 1024,
    timeoutMs: 90_000,
    prompt: `Complete the rest of the sequence, making sure that the parentheses are closed properly. Input: { < [ < ( < [ ] > ) < > < { } > { < > { } { { < [ < < { } [ { } ] < > > > ] < > > } < [ [ ] ] > } } > ] [ ( ) ] > } [ { ( < ( ( ( [ { } ] ) ) ) > ) } ] [ < ( ) ( ( { ( ) [ { { ( { } ) } } ] } ) ) >
只输出需要补齐的括号序列，不要输出解释。`,
    criteria: 'Official answer ]',
    judge: (answer) => pickBrackets(answer, ']'),
  },
  {
    id: 'bbh-bool',
    category: 'formal',
    title: '布尔优先级求值',
    titleEn: 'Boolean Precedence Evaluation',
    source: 'BIG-Bench Hard · boolean_expressions',
    maxTokens: 1024,
    timeoutMs: 90_000,
    prompt: `False and False and False or not False is
只输出 True 或 False，不要输出解释。`,
    criteria: 'Official answer True',
    judge: (answer) => pickBool(answer, 'True'),
  },
]
