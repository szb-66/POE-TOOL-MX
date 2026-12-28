function levenshtein(left, right) {
  const shorter = left.length < right.length ? left : right
  const longer = left.length < right.length ? right : left
  if (!longer.length) return shorter.length
  let previous = Array.from({ length: shorter.length + 1 }, (_, index) => index)
  for (let row = 1; row <= longer.length; row++) {
    const current = [row]
    for (let column = 1; column <= shorter.length; column++) {
      const cost = longer[row - 1] === shorter[column - 1] ? 0 : 1
      current.push(Math.min(current[column - 1] + 1, previous[column] + 1, previous[column - 1] + cost))
    }
    previous = current
  }
  return previous[shorter.length]
}

export function textSimilarity(left, right) {
  if (!left && !right) return 1
  if (!left || !right) return 0
  const distance = levenshtein(left, right)
  return Math.max(0, 1 - distance / Math.max(left.length, right.length))
}
