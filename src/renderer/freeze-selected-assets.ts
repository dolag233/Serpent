/**
 * Keep selected cards visible at their previous canvas indices while a
 * refreshed result set applies new sort/filter values. Unselected cards keep
 * the newest query order; selected cards use the newest matching row when
 * available and fall back to their last visible row when a filter removes
 * them. Callers should reset the previous snapshot when the browse scope
 * changes.
 */
export function freezeSelectedAssets<T extends { assetId: string }>(input: {
  previous: readonly T[];
  latest: readonly T[];
  selectedAssetIds: readonly string[];
}): T[] {
  const selected = new Set(input.selectedAssetIds);
  if (selected.size === 0 || input.previous.length === 0) return [...input.latest];

  const latestById = new Map(input.latest.map((asset) => [asset.assetId, asset]));
  const frozen = input.previous.filter((asset) => selected.has(asset.assetId));
  if (frozen.length === 0) return [...input.latest];

  const result = input.latest.filter((asset) => !selected.has(asset.assetId));
  for (const asset of frozen) {
    const previousIndex = input.previous.findIndex((candidate) => candidate.assetId === asset.assetId);
    const position = Math.min(previousIndex, result.length);
    result.splice(position, 0, latestById.get(asset.assetId) ?? asset);
  }
  return result;
}
