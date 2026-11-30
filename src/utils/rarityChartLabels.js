export function buildRarityChartLabels(items = [], formatCount = String) {
  const total = items.reduce((sum, item) => sum + Number(item.value), 0);
  const share = value => `${(total > 0 ? Number(value) * 100 / total : 0).toFixed(1)}%`;
  return {
    share,
    legend(label, entry) {
      const count = entry?.payload?.value ?? items.find(item => item.name === label)?.value ?? 0;
      return `${label} (${formatCount(count)} · ${share(count)})`;
    },
  };
}
