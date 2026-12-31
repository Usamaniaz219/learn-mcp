// Finds anything a packed page would have to download: a script, style sheet,
// image or font that isn't inside the file. Only the page's own tags and styles
// are searched. The text inside its scripts is skipped, because React's code
// mentions web addresses that it never opens.
export function outsideFiles(html: string): string[] {
  const tagsOnly = html.replace(/(<script\b[^>]*>)[\s\S]*?<\/script>/gi, "$1</script>");
  const links = [...tagsOnly.matchAll(/<(?:script|link|img|iframe|source)\b[^>]*?\s(?:src|href)\s*=\s*["']?([^"'\s>]+)/gi)].map((m) => m[1]!);
  const styles = [...tagsOnly.matchAll(/(?:url\(|@import\s+)\s*["']?([^"')\s;]+)/gi)].map((m) => m[1]!);
  return [...links, ...styles].filter((address) => !address.startsWith("data:") && !address.startsWith("#"));
}
