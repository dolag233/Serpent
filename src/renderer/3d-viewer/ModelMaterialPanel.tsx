import { useMemo, useState } from 'react';
import {
  hasAnyModelMaterialOverride,
  MODEL_TEXTURE_EXTENSIONS,
  WORKFLOW_TEXTURE_SLOTS,
  type ModelMaterialRendererPatch,
  type ModelMaterialWorkflow,
  type ModelTextureSlot,
  type ResolvedModelMaterialsConfig,
} from '../../shared/model-materials';
import type { LinkedFolderSummary, ManagedFolderSummary } from '../../shared/asset-types';
import type { SerpentLibraryApi } from '../../shared/library-api';
import { useEscapeLayer } from '../escape-layer-stack';
import { useLocale } from '../i18n';
import { Icon } from '../Icons';
import { LibraryResourcePickerDialog } from '../LibraryResourcePickerDialog';
import { Button, Select } from '../ui/primitives';
import type { ModelMaterialSlotInfo } from './model-material-overrides';

export interface ModelMaterialPanelProps {
  readonly open: boolean;
  readonly libraryId: string;
  readonly api: SerpentLibraryApi;
  readonly slots: readonly ModelMaterialSlotInfo[];
  readonly materialsConfig: ResolvedModelMaterialsConfig;
  readonly folders?: readonly ManagedFolderSummary[];
  readonly linkedFolders?: readonly LinkedFolderSummary[];
  readonly busy?: boolean;
  readonly onSetSlotPatch: (materialName: string, patch: ModelMaterialRendererPatch) => Promise<void>;
  readonly onResetSlot: (materialName: string) => Promise<void>;
  readonly onResetAll: () => Promise<void>;
  readonly onClose: () => void;
}

function textureSlotLabel(
  slotKey: ModelTextureSlot,
  workflow: ModelMaterialWorkflow,
  t: ReturnType<typeof useLocale>['t'],
): string {
  switch (slotKey) {
    case 'baseColor':
      return workflow === 'specular-glossiness'
        ? t('viewer3d.materialPanel.slots.diffuse')
        : t('viewer3d.materialPanel.slots.baseColor');
    case 'normal':
      return t('viewer3d.materialPanel.slots.normal');
    case 'metallic':
      return t('viewer3d.materialPanel.slots.metallic');
    case 'specular':
      return t('viewer3d.materialPanel.slots.specular');
    case 'roughness':
      return t('viewer3d.materialPanel.slots.roughness');
    case 'glossiness':
      return t('viewer3d.materialPanel.slots.glossiness');
  }
}

export function ModelMaterialPanel({
  open,
  libraryId,
  api,
  slots,
  materialsConfig,
  folders = [],
  linkedFolders = [],
  busy = false,
  onSetSlotPatch,
  onResetSlot,
  onResetAll,
  onClose,
}: ModelMaterialPanelProps) {
  const { t } = useLocale();
  const [selectedSlotState, setSelectedSlotState] = useState<string>('');
  const [pickingSlotKey, setPickingSlotKey] = useState<ModelTextureSlot | null>(null);

  useEscapeLayer(open && pickingSlotKey === null, 'popover', onClose);

  const selectedSlotInfo = useMemo(() => {
    if (slots.length === 0) return null;
    return slots.find((slot) => slot.slotName === selectedSlotState) ?? slots[0] ?? null;
  }, [selectedSlotState, slots]);
  const selectedSlotName = selectedSlotInfo?.slotName ?? '';

  const currentOverride = selectedSlotName ? materialsConfig.materials[selectedSlotName] : undefined;
  const workflow: ModelMaterialWorkflow = currentOverride?.workflow ?? 'metallic-roughness';
  const activeTextureKeys = useMemo(() => WORKFLOW_TEXTURE_SLOTS[workflow], [workflow]);

  const anySlotMissing = useMemo(
    () =>
      activeTextureKeys.some((key) => Boolean(currentOverride?.textures[key]?.missing)),
    [activeTextureKeys, currentOverride],
  );

  if (!open) return null;

  const hasAnyOverrides = hasAnyModelMaterialOverride(materialsConfig);

  return (
    <>
      <div
        aria-label={t('viewer3d.materialPanel.title')}
        className="model-viewer-material-panel"
        onContextMenu={(event) => event.stopPropagation()}
        onPointerDown={(event) => event.stopPropagation()}
        role="region"
      >
        <div className="model-viewer-material-panel-header">
          <div className="model-viewer-material-panel-title">
            <Icon name="material" size={14} />
            <span>{t('viewer3d.materialPanel.title')}</span>
          </div>
          <button
            aria-label={t('resourcePicker.cancel')}
            className="model-viewer-icon-button"
            onClick={onClose}
            type="button"
          >
            <Icon name="close" size={14} />
          </button>
        </div>

        {slots.length === 0 ? (
          <div className="model-viewer-material-empty">
            {t('viewer3d.materialPanel.noMaterialSlots')}
          </div>
        ) : (
          <div className="model-viewer-material-panel-body">
            <div className="model-viewer-material-field">
              <span className="model-viewer-material-label">
                {t('viewer3d.materialPanel.slotLabel')}
              </span>
              <Select
                disabled={busy}
                onValueChange={(value) => setSelectedSlotState(value)}
                options={slots.map((slot) => ({
                  value: slot.slotName,
                  label: slot.slotName,
                }))}
                value={selectedSlotName}
              />
            </div>

            <div className="model-viewer-material-field">
              <span className="model-viewer-material-label">
                {t('viewer3d.materialPanel.workflowLabel')}
              </span>
              <Select
                disabled={busy || !selectedSlotName}
                onValueChange={(value) => {
                  if (!selectedSlotName) return;
                  void onSetSlotPatch(selectedSlotName, {
                    workflow: value as ModelMaterialWorkflow,
                  });
                }}
                options={[
                  {
                    value: 'metallic-roughness',
                    label: t('viewer3d.materialPanel.workflows.metallicRoughness'),
                  },
                  {
                    value: 'specular-glossiness',
                    label: t('viewer3d.materialPanel.workflows.specularGlossiness'),
                  },
                ]}
                value={workflow}
              />
            </div>

            {anySlotMissing && (
              <div className="model-viewer-material-missing-banner">
                <Icon name="warning" size={14} />
                <span>{t('viewer3d.materialPanel.missingHint')}</span>
              </div>
            )}

            <div className="model-viewer-material-textures">
              {activeTextureKeys.map((slotKey) => {
                const tex = currentOverride?.textures[slotKey];
                const embedded = selectedSlotInfo?.embeddedTextures[slotKey];
                const previewSrc =
                  tex && !tex.missing && tex.url
                    ? tex.url
                    : !tex && embedded?.previewUrl
                      ? embedded.previewUrl
                      : null;
                return (
                  <div className="model-viewer-material-tex-row" key={slotKey}>
                    <div
                      className={`model-viewer-material-tex-preview${tex?.missing ? ' is-missing' : ''}`}
                    >
                      {previewSrc ? (
                        <img
                          alt={tex ? tex.displayName : t('viewer3d.materialPanel.embedded')}
                          src={previewSrc}
                        />
                      ) : !tex && embedded ? (
                        <Icon name="material" size={14} />
                      ) : null}
                    </div>
                    <div className="model-viewer-material-tex-info">
                      <span className="model-viewer-material-tex-slot-name">
                        {textureSlotLabel(slotKey, workflow, t)}
                      </span>
                      <span
                        className={`model-viewer-material-tex-file${tex?.missing ? ' is-missing' : ''}`}
                        title={tex?.displayName ?? undefined}
                      >
                        {tex
                          ? tex.displayName
                          : embedded
                            ? t('viewer3d.materialPanel.embedded')
                            : t('viewer3d.materialPanel.unset')}
                        {tex?.missing && (
                          <span className="model-viewer-material-missing-badge">
                            {t('viewer3d.materialPanel.missingBadge')}
                          </span>
                        )}
                      </span>
                    </div>
                    <div className="model-viewer-material-tex-actions">
                      <Button
                        disabled={busy}
                        onClick={() => setPickingSlotKey(slotKey)}
                        size="sm"
                      >
                        {t('viewer3d.materialPanel.pickFromLibrary')}
                      </Button>
                      <Button
                        disabled={busy}
                        onClick={() => {
                          if (!selectedSlotName) return;
                          void api.pickModelTextureFile({ libraryId }).then((res) => {
                            if (!res.ok || res.value.canceled) return;
                            return onSetSlotPatch(selectedSlotName, {
                              textures: {
                                [slotKey]: {
                                  kind: 'external-token',
                                  token: res.value.token,
                                  displayName: res.value.displayName,
                                },
                              },
                            });
                          });
                        }}
                        size="sm"
                      >
                        {t('viewer3d.materialPanel.pickExternal')}
                      </Button>
                      {tex && (
                        <button
                          aria-label={t('viewer3d.materialPanel.clearTexture')}
                          className="model-viewer-icon-button"
                          disabled={busy}
                          onClick={() => {
                            if (!selectedSlotName) return;
                            void onSetSlotPatch(selectedSlotName, {
                              textures: { [slotKey]: null },
                            });
                          }}
                          title={t('viewer3d.materialPanel.clearTexture')}
                          type="button"
                        >
                          <Icon name="close" size={12} />
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="model-viewer-material-footer">
              <Button
                disabled={busy || !currentOverride}
                onClick={() => {
                  if (!selectedSlotName) return;
                  void onResetSlot(selectedSlotName);
                }}
                size="sm"
              >
                {t('viewer3d.materialPanel.resetSlot')}
              </Button>
              <Button
                disabled={busy || !hasAnyOverrides}
                onClick={() => {
                  void onResetAll();
                }}
                size="sm"
              >
                {t('viewer3d.materialPanel.resetAll')}
              </Button>
            </div>
          </div>
        )}
      </div>

      <LibraryResourcePickerDialog
        allowedExtensions={MODEL_TEXTURE_EXTENSIONS}
        api={api}
        folders={folders}
        libraryId={libraryId}
        linkedFolders={linkedFolders}
        mode="asset"
        onClose={() => setPickingSlotKey(null)}
        onSelectAsset={(asset) => {
          if (!selectedSlotName || !pickingSlotKey) return;
          void onSetSlotPatch(selectedSlotName, {
            textures: {
              [pickingSlotKey]: {
                kind: 'asset',
                assetId: asset.assetId,
                displayName: asset.displayName,
              },
            },
          });
        }}
        open={pickingSlotKey !== null}
        title={t('viewer3d.materialPanel.pickAssetTitle')}
      />
    </>
  );
}
