import nodeFetch, { RequestInit } from "node-fetch";
import type {
  attachmentVO,
  FieldFormatJSONSchema,
  FieldSchemaVO,
  RecordVO,
  ResponseVO,
  SelectFieldOptionVO,
  ViewVO,
} from "./types.js";

/** AITable API limit: create / update / delete accept at most 10 records per request. */
export const MAX_RECORDS_PER_REQUEST = 10;

/** Field types whose values are computed by AITable and cannot be written. */
const READ_ONLY_FIELD_TYPES = new Set([
  "Formula",
  "LookUp",
  "AutoNumber",
  "CreatedTime",
  "LastModifiedTime",
  "CreatedBy",
  "LastModifiedBy",
  "Button",
]);

export type CellConversionResult = {
  cells: Record<string, unknown>;
  /** Human-readable notes about values that were dropped or could not be matched. */
  warnings: string[];
};

export class AitableService {
  private readonly apiKey: string;

  private readonly baseUrl: string;

  private readonly fetch: typeof nodeFetch;

  constructor(
    apiKey: string,
    baseUrl: string,
    fetch: typeof nodeFetch = nodeFetch
  ) {
    if (!apiKey) {
      // stdout is reserved for the MCP protocol; diagnostics must go to stderr.
      console.error("Please set the AITABLE_API_KEY environment variable.");
    }

    this.apiKey = apiKey;
    this.baseUrl = baseUrl;
    this.fetch = fetch;
  }

  public async fetchFromAPI<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<ResponseVO<T>> {
    const response = await this.fetch(`${this.baseUrl}${endpoint}`, {
      ...options,
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        ...options.headers,
      },
    });

    const rawText = await response.text();
    let responseJson: ResponseVO<T>;
    try {
      responseJson = JSON.parse(rawText) as ResponseVO<T>;
    } catch {
      throw new Error(
        `AITable API returned a non-JSON response (HTTP ${response.status}): ${rawText.slice(0, 300)}`
      );
    }

    if (!response.ok) {
      throw new Error(
        `AITable API Error (HTTP ${response.status} ${response.statusText}): ${responseJson.message ?? rawText.slice(0, 300)}`
      );
    }

    return responseJson;
  }

  /**
   * Validates required parameters and builds a query string from provided parameters
   * @param params Object containing parameters to validate and convert to query string
   * @param requiredParams Array of parameter names that are required
   * @returns Formatted query string starting with '?' if parameters exist
   */
  public buildQueryString(
    params: Record<string, any>,
    requiredParams: string[] = []
  ): string {
    for (const param of requiredParams) {
      if (
        params[param] === undefined ||
        params[param] === null ||
        params[param] === ""
      ) {
        throw new Error(`Query parameter '${param}' is required.`);
      }
    }

    const queryParams: string[] = [];

    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null) continue;

      if (key === "sort" && Array.isArray(value)) {
        // The records API expects bracket notation (sort[0][field]=...&sort[0][order]=...), not JSON.
        value.forEach((s: { field: string; order: string }, i: number) => {
          queryParams.push(`${encodeURIComponent(`sort[${i}][field]`)}=${encodeURIComponent(s.field)}`);
          queryParams.push(`${encodeURIComponent(`sort[${i}][order]`)}=${encodeURIComponent(s.order)}`);
        });
        continue;
      }

      if (Array.isArray(value)) {
        if (value.length > 0) {
          const arrayStr = JSON.stringify(value);
          queryParams.push(
            `${encodeURIComponent(key)}=${encodeURIComponent(arrayStr)}`
          );
        }
      } else if (typeof value === "object") {
        const objStr = JSON.stringify(value);
        queryParams.push(
          `${encodeURIComponent(key)}=${encodeURIComponent(objStr)}`
        );
      } else if (value !== "") {
        queryParams.push(
          `${encodeURIComponent(key)}=${encodeURIComponent(value.toString())}`
        );
      }
    }

    return queryParams.length > 0 ? `?${queryParams.join("&")}` : "";
  }

  /**
   * get the type-specific keywords for a field based on its type.
   *
   * warning: To use Structured Outputs, all fields or function parameters must be specified as `required`.
   * Although all fields must be required (and the model will return a value for each parameter), it is possible to emulate an optional parameter by using a union type with `null`.
   */
  private _getKeywordByFieldType(field: FieldSchemaVO): object | null {
    if (["Text", "SingleText", "Email", "URL", "Phone"].includes(field.type)) {
      return { type: "string" };
    }

    if (field.type === "Checkbox") {
      return { type: "boolean" };
    }

    if (["Number", "Currency", "Percent"].includes(field.type)) {
      return { type: "number" };
    }

    if (field.type === "Rating") {
      const description =
        field.property && "max" in field.property
          ? `Rating from 0 to ${field.property.max}. if over ${field.property.max}, reduce to ${field.property.max}`
          : "";
      return { type: "integer", description };
    }

    if (field.type === "DateTime") {
      return {
        type: "string",
        description:
          "Date or date-time in ISO 8601 format, e.g. 2026-12-31 or 2026-12-31T09:00:00+07:00. Converted to a millisecond timestamp before writing.",
      };
    }

    if (field.type === "SingleSelect") {
      return {
        type: "string",
        enum: field.property?.options?.map(
          (option: SelectFieldOptionVO) => option.name
        ),
        description:
          "Single selection from the provided options. If no options are available, return a null value.",
      };
    }

    if (field.type === "MultiSelect") {
      if (field.property && "options" in field.property) {
        const enumValues = field.property.options.map(
          (option: SelectFieldOptionVO) => option.name
        );
        return {
          type: "array",
          items: {
            type: "string",
            enum: enumValues,
            description: "one or more selections",
          },
        };
      }
    }

    if (field.type === "OneWayLink" || field.type === "TwoWayLink") {
      return {
        type: "array",
        items: { type: "string" },
        description: `Record IDs (rec...) of linked records${field.property?.foreignDatasheetId ? ` in datasheet ${field.property.foreignDatasheetId}` : ""}. Use list_records on that datasheet to find them.`,
      };
    }

    if (field.type === "Member") {
      return {
        type: "array",
        items: { type: "string" },
        description: "Unit IDs of space members. Passed to AITable unchanged.",
      };
    }

    if (field.type === "Attachment") {
      return {
        type: "array",
        items: {
          properties: {
            token: { type: "string" },
            name: { type: "string" },
            mimeType: { type: "string" },
            url: { type: "string" },
            size: { type: "number" },
            height: { type: "number", nullable: true },
            width: { type: "number", nullable: true },
          },
        },
      };
    }

    return null; // Field type not supported for writing
  }

  /**
   * Convert one user-supplied value to the cell format the AITable write API expects.
   * Returns `undefined` when the value cannot be written (the caller records a warning).
   * Returns `null` to explicitly clear a cell.
   */
  private _getCellValueByFieldType(
    field: FieldSchemaVO,
    fieldValue: unknown,
    warnings: string[]
  ): unknown {
    // Explicit null clears the cell, for any writable type.
    if (fieldValue === null) {
      return null;
    }

    switch (field.type) {
      case "Text":
      case "SingleText":
      case "Email":
      case "URL":
      case "Phone":
        return String(fieldValue);

      case "SingleSelect": {
        const name = String(fieldValue);
        const options = (field.property?.options as SelectFieldOptionVO[] | undefined) ?? [];
        if (options.length > 0 && !options.some((o) => o.name === name)) {
          warnings.push(
            `Field "${field.name}": option "${name}" does not exist (valid: ${options.map((o) => o.name).join(", ")}). AITable may reject it or create a new option.`
          );
        }
        return name;
      }

      case "MultiSelect": {
        const names = Array.isArray(fieldValue)
          ? fieldValue.map(String)
          : [String(fieldValue)];
        const options = (field.property?.options as SelectFieldOptionVO[] | undefined) ?? [];
        if (options.length > 0) {
          const unknown = names.filter((n) => !options.some((o) => o.name === n));
          if (unknown.length > 0) {
            warnings.push(
              `Field "${field.name}": unknown option(s) ${unknown.map((n) => `"${n}"`).join(", ")} (valid: ${options.map((o) => o.name).join(", ")}).`
            );
          }
        }
        // The record API writes select options by name, not by option id.
        return names;
      }

      case "Checkbox":
        if (typeof fieldValue === "string") {
          return ["true", "1", "yes", "ya"].includes(fieldValue.trim().toLowerCase());
        }
        return Boolean(fieldValue);

      case "Number":
      case "Currency":
      case "Percent":
      case "Rating": {
        const n = Number(fieldValue);
        if (Number.isNaN(n)) {
          warnings.push(`Field "${field.name}": "${String(fieldValue)}" is not a number; skipped.`);
          return undefined;
        }
        return n;
      }

      case "DateTime": {
        if (typeof fieldValue === "number") {
          return fieldValue;
        }
        const s = String(fieldValue).trim();
        if (s === "") {
          return null;
        }
        const ts = new Date(s).getTime();
        if (Number.isNaN(ts)) {
          warnings.push(`Field "${field.name}": "${s}" is not a valid date; skipped.`);
          return undefined;
        }
        return ts;
      }

      case "OneWayLink":
      case "TwoWayLink":
      case "Member":
        return Array.isArray(fieldValue) ? fieldValue.map(String) : [String(fieldValue)];

      case "Attachment":
        return fieldValue;

      default:
        if (READ_ONLY_FIELD_TYPES.has(field.type)) {
          warnings.push(`Field "${field.name}" is a computed ${field.type} field and cannot be written; skipped.`);
        } else {
          warnings.push(`Field "${field.name}" has unsupported type ${field.type}; skipped.`);
        }
        return undefined;
    }
  }

  /**
   * Convert `{fieldName: value}` into cells for the write API.
   * Unknown field names and unwritable values are reported in `warnings` instead of failing silently.
   */
  public convertFieldValuesToCellFormat(
    fieldsSchema: FieldSchemaVO[],
    fieldValues: Record<string, unknown>
  ): CellConversionResult {
    const cells: Record<string, unknown> = {};
    const warnings: string[] = [];
    const byName = new Map(fieldsSchema.map((f) => [f.name, f]));

    for (const [name, value] of Object.entries(fieldValues)) {
      if (value === undefined) continue;
      const field = byName.get(name);
      if (!field) {
        warnings.push(`Field "${name}" does not exist in this datasheet; skipped.`);
        continue;
      }
      const cellValue = this._getCellValueByFieldType(field, value, warnings);
      if (cellValue !== undefined) {
        cells[name] = cellValue;
      }
    }

    return { cells, warnings };
  }

  /**
   * Generate a JSON schema based on the provided fields.
   */
  public getFieldsJSONSchema(fields: FieldSchemaVO[]): FieldFormatJSONSchema {
    const schema: {
      type: string;
      properties: Record<string, unknown>;
      additionalProperties: boolean;
      required: string[];
    } = {
      type: "object",
      properties: {},
      additionalProperties: false,
      required: [],
    };

    fields.forEach((field) => {
      const keywordsForField = this._getKeywordByFieldType(field);
      if (keywordsForField) {
        schema.properties[field.name] = keywordsForField;
        schema.required.push(field.name);
      }
    });

    return {
      type: "json_schema",
      json_schema: {
        name: "fields_in_datasheet",
        schema,
        strict: true,
      },
    };
  }

  private async _fetchFileViaURL(file_url: string): Promise<Blob> {
    if (!file_url) {
      throw new Error("file_url is required.");
    }
    const response = await this.fetch(file_url);

    if (!response.ok) {
      throw new Error(
        `Fetch file error: ${response.statusText}. Response: ${await response.text()}`
      );
    }

    return response.blob();
  }

  public async uploadFileToSpace(
    node_id: string,
    file_url: string,
    file_name?: string,
  ): Promise<ResponseVO<attachmentVO[]>> {
    if (!file_name) {
      const url = new URL(file_url);
      file_name = url.pathname.split("/").pop() || "file_" + new Date().getTime();
    }

    const fileBlob = await this._fetchFileViaURL(file_url);
    const formData = new FormData();
    formData.append("file", fileBlob, file_name);

    const endpoint = `/v1/datasheets/${node_id}/attachments`;

    const response = await this.fetch(`${this.baseUrl}${endpoint}`, {
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: formData,
      method: "POST",
    });

    const responseJson = (await response.json()) as ResponseVO<attachmentVO[]>;

    if (!response.ok) {
      throw new Error(
        `AITable API Error: ${response.statusText}. Response: ${responseJson.message}`
      );
    }

    return responseJson;
  }

  public async getDatasheetFieldsSchema(
    node_id: string
  ): Promise<ResponseVO<{ fields: FieldSchemaVO[] }>> {
    if (!node_id) {
      throw new Error("The datasheet ID (node_id) is required.");
    }

    return this.fetchFromAPI(`/v1/datasheets/${node_id}/fields`, {
      method: "GET",
    });
  }

  private _chunk<T>(items: T[], size = MAX_RECORDS_PER_REQUEST): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
      chunks.push(items.slice(i, i + size));
    }
    return chunks;
  }

  public async createDatasheetRecord(
    node_id: string,
    cells: Record<string, unknown>
  ): Promise<ResponseVO<{ records: RecordVO[] }>> {
    return this.fetchFromAPI(`/v1/datasheets/${node_id}/records`, {
      method: "POST",
      body: JSON.stringify({ records: [{ fields: cells }] }),
    });
  }

  /** Create many records, split into batches of 10. Stops at the first failing batch. */
  public async createDatasheetRecords(
    node_id: string,
    cellsList: Record<string, unknown>[]
  ): Promise<RecordVO[]> {
    const created: RecordVO[] = [];
    for (const batch of this._chunk(cellsList)) {
      const result: ResponseVO<{ records: RecordVO[] }> = await this.fetchFromAPI(
        `/v1/datasheets/${node_id}/records`,
        {
          method: "POST",
          body: JSON.stringify({ records: batch.map((fields) => ({ fields })) }),
        }
      );
      if (!result.success) {
        throw new Error(
          `Failed after creating ${created.length} record(s): ${result.message || "unknown error"}`
        );
      }
      created.push(...result.data.records);
    }
    return created;
  }

  /** PATCH records (only the given fields change), split into batches of 10. */
  public async updateDatasheetRecords(
    node_id: string,
    updates: { recordId: string; fields: Record<string, unknown> }[]
  ): Promise<RecordVO[]> {
    const updated: RecordVO[] = [];
    for (const batch of this._chunk(updates)) {
      const result: ResponseVO<{ records: RecordVO[] }> = await this.fetchFromAPI(
        `/v1/datasheets/${node_id}/records`,
        {
          method: "PATCH",
          body: JSON.stringify({ records: batch }),
        }
      );
      if (!result.success) {
        throw new Error(
          `Failed after updating ${updated.length} record(s): ${result.message || "unknown error"}`
        );
      }
      updated.push(...result.data.records);
    }
    return updated;
  }

  /** Delete records by ID, split into batches of 10. Returns the IDs actually deleted. */
  public async deleteDatasheetRecords(
    node_id: string,
    recordIds: string[]
  ): Promise<string[]> {
    const deleted: string[] = [];
    for (const batch of this._chunk(recordIds)) {
      const qs = `?recordIds=${batch.map(encodeURIComponent).join(",")}`;
      const result: ResponseVO<unknown> = await this.fetchFromAPI(
        `/v1/datasheets/${node_id}/records${qs}`,
        { method: "DELETE" }
      );
      if (!result.success) {
        throw new Error(
          `Failed after deleting ${deleted.length} record(s): ${result.message || "unknown error"}`
        );
      }
      deleted.push(...batch);
    }
    return deleted;
  }

  /** AITable rejects a SingleText field without a property object (verified against the live API). */
  private _withDefaultFieldProperty<T extends { type: string; property?: unknown }>(field: T): T {
    if (field.type === "SingleText" && field.property === undefined) {
      return { ...field, property: { defaultValue: "" } };
    }
    return field;
  }

  public async getDatasheetViews(node_id: string): Promise<ResponseVO<{ views: ViewVO[] }>> {
    return this.fetchFromAPI(`/v1/datasheets/${node_id}/views`, { method: "GET" });
  }

  public async createDatasheet(
    space_id: string,
    body: { name: string; description?: string; folderId?: string; preNodeId?: string; fields?: unknown[] }
  ): Promise<ResponseVO<{ id: string; createdAt: number; fields: { id: string; name: string }[] }>> {
    const fields = body.fields?.map((f) => this._withDefaultFieldProperty(f as { type: string; name: string; property?: unknown }));
    return this.fetchFromAPI(`/v1/spaces/${space_id}/datasheets`, {
      method: "POST",
      body: JSON.stringify({ ...body, fields }),
    });
  }

  public async createField(
    space_id: string,
    node_id: string,
    body: { type: string; name: string; property?: unknown }
  ): Promise<ResponseVO<{ id: string; name: string }>> {
    return this.fetchFromAPI(`/v1/spaces/${space_id}/datasheets/${node_id}/fields`, {
      method: "POST",
      body: JSON.stringify(this._withDefaultFieldProperty(body)),
    });
  }
}
