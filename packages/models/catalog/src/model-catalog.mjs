/**
 * Неизменяемый каталог моделей и строгое разрешение идентификаторов.
 * Адаптация функций `getModelById`, `getBaseModelId`, `isThinkingModelId`, `getResolvedModelId`,
 * `getModelLabel`, `normalizeModelId` из `src/api/modelCatalog.ts` (PerplexiCode-Kilo 4.5.2, MIT),
 * но без глобального изменяемого состояния: каждый экземпляр соответствует одному снимку.
 *
 * Инвариант «без молчаливой подмены»: неизвестный идентификатор возвращается как есть
 * (`known: false`), а не заменяется ближайшей/«лучшей» моделью. Решение о fallback принимает
 * вызывающая сторона явно (см. `stopOnFallback` в @perkilo/models-routing).
 */

import { LEGACY_MODEL_ALIASES, buildModelsFromConfig } from './catalog-builder.mjs';

/** @typedef {import('./catalog-builder.mjs').ModelInfo} ModelInfo */
/** @typedef {import('./config-normalizer.mjs').ModelsConfigSnapshot} ModelsConfigSnapshot */

export class ModelCatalog {
  /**
   * @param {{
   *   config: ModelsConfigSnapshot,
   *   source: 'bundled' | 'remote-verified',
   *   snapshotDate?: string,
   *   sha256?: string,
   *   models?: ModelInfo[]
   * }} input
   */
  constructor(input) {
    this.config = input.config;
    this.source = input.source;
    this.snapshotDate = input.snapshotDate ?? 'unknown';
    this.sha256 = input.sha256;
    this.models = input.models ?? buildModelsFromConfig(input.config);
    /** @type {Map<string, ModelInfo>} */
    this.byId = new Map(this.models.map((m) => [m.id, m]));
    /** @type {Map<string, ModelInfo>} */
    this.byThinkingId = new Map(
      this.models.filter((m) => m.thinkingModelId).map((m) => [/** @type {string} */ (m.thinkingModelId), m])
    );
    Object.freeze(this);
  }

  /** @param {string} modelId */
  hasModel(modelId) {
    return this.getModelById(modelId) !== undefined;
  }

  /**
   * @param {string} modelId
   * @returns {string}
   */
  getBaseModelId(modelId) {
    const trimmed = typeof modelId === 'string' ? modelId.trim() : '';
    if (!trimmed) return trimmed;
    if (this.byId.has(trimmed)) return trimmed;
    const thinkingOwner = this.byThinkingId.get(trimmed);
    if (thinkingOwner) return thinkingOwner.id;
    const alias = /** @type {Record<string, string>} */ (LEGACY_MODEL_ALIASES)[trimmed.toLowerCase()];
    if (alias && this.byId.has(alias)) return alias;
    return trimmed;
  }

  /**
   * @param {string} modelId
   * @returns {ModelInfo | undefined}
   */
  getModelById(modelId) {
    return this.byId.get(this.getBaseModelId(modelId));
  }

  /** @param {string} modelId */
  isThinkingModelId(modelId) {
    const trimmed = typeof modelId === 'string' ? modelId.trim() : '';
    return Boolean(trimmed) && !this.byId.has(trimmed) && this.byThinkingId.has(trimmed);
  }

  /** @param {string} modelId */
  modelSupportsThinking(modelId) {
    return Boolean(this.getModelById(modelId)?.supportsThinking);
  }

  /**
   * Строгое разрешение: возвращает идентификатор запроса и признак известности.
   * Неизвестный идентификатор НЕ подменяется.
   * @param {string} modelId
   * @param {boolean} thinking
   * @returns {{ known: boolean, baseModelId: string, requestModelId: string, thinkingApplied: boolean, model?: ModelInfo }}
   */
  resolve(modelId, thinking) {
    const baseModelId = this.getBaseModelId(modelId);
    const model = this.byId.get(baseModelId);
    if (!model) {
      return { known: false, baseModelId, requestModelId: baseModelId, thinkingApplied: false };
    }
    const useThinking = Boolean(thinking && model.thinkingModelId);
    return {
      known: true,
      baseModelId: model.id,
      requestModelId: useThinking ? /** @type {string} */ (model.thinkingModelId) : model.id,
      thinkingApplied: useThinking,
      model,
    };
  }

  /**
   * @param {string} modelId
   * @param {boolean} [thinking]
   */
  getResolvedModelId(modelId, thinking = false) {
    return this.resolve(modelId, thinking).requestModelId;
  }

  /**
   * @param {string} modelId
   * @param {boolean} [thinking]
   */
  getModelLabel(modelId, thinking = false) {
    const trimmed = typeof modelId === 'string' ? modelId.trim() : '';
    if (!trimmed) return modelId;
    const exact = this.byId.get(trimmed);
    if (exact) return thinking && exact.supportsThinking ? `${exact.label} Thinking` : exact.label;
    const owner = this.byThinkingId.get(trimmed);
    if (owner) return `${owner.label} Thinking`;
    const model = this.getModelById(trimmed);
    if (!model) return trimmed;
    return thinking && model.supportsThinking ? `${model.label} Thinking` : model.label;
  }
}
