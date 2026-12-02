#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolResult,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from "zod";
import { AitableService } from './aitableService.js';
import type {
  SpaceVO,
  ResponseVO,
  NodeVO,
  GetRecordsResponeDataVO,
  FieldFormatJSONSchema,
  attachmentVO,
  ToolNodeVO
} from "./types.js";


// Create an MCP server
const server = new McpServer({
  name: "AITable MCP Server",
  version: "1.1.0"
}, {
  instructions: "This server reads and writes AITable.ai data. Typical flow: list_spaces -> search_nodes (node_type \"Datasheet\") -> get_fields_schema -> list_records / create_records / update_records. Field values are keyed by field name. Always read a record's recordId from list_records before updating or deleting it, and confirm with the user before delete_records.",
});

const apitableApiKey = process.env.AITABLE_API_KEY ?? '';
const apitableBaseUrl = (process.env.AITABLE_BASE_URL || "https://aitable.ai/fusion").replace(/\/+$/, "");

const aitableService = new AitableService(apitableApiKey, apitableBaseUrl);

const formatToolResponse = (data: unknown, isError = false): CallToolResult => {
  return {
    content: [{
      type: 'text',
      mimeType: 'application/json',
      text: JSON.stringify(data),
    }],
    isError,
  };
};

const errorResponse = (error: unknown): CallToolResult =>
  formatToolResponse({
    success: false,
    message: error instanceof Error ? error.message : "Unknown error occurred",
  }, true);

server.tool("list_spaces",
  "Fetches all workspaces that the currently authenticated user has permission to access.",
  async () => {
    try {
      const result: ResponseVO<{ spaces: SpaceVO[] }> = await aitableService.fetchFromAPI("/v1/spaces", {
        method: "GET",
      });

      if (!result.success) {
        console.error("Failed to fetch spaces:", result.message || "Unknown error");
        return formatToolResponse({
          success: false,
          message: result.message || "Failed to fetch spaces"
        }, true);
      }

      return formatToolResponse({
        success: true,
        data: {
          spaces: result.data.spaces,
          definitions: {
            id: "The workspace ID",
            name: "The name of the workspace",
            isAdmin: "Indicates if the user has admin permissions in the workspace"
          }
        }
      });
    }
    catch (error) {
      console.error("Error in list_spaces:", error);
      return formatToolResponse({
        success: false,
        message: error instanceof Error ? error.message : "Unknown error occurred"
      }, true);
    }
  }
);

server.tool("search_nodes",
  "Retrieve nodes based on specific types, permissions, and queries. Nodes in AITable can be of several types: datasheets (also known as sheets, or spreadsheets), form, dashboard, and folders.",
  {
    space_id: z.string().describe('The ID of the workspace to fetch nodes from.'),
    node_type: z.string().describe('Filter the node list to only include nodes of the specified type. Common types include: "Datasheet", "Form", "Automation", "Folder", "Mirror"'),
    query: z.string().optional().describe('A search query to filter nodes by name. If not specified, all nodes will be returned.'),
  },
  async ({ space_id, node_type, query }) => {
    try {
      // Validate the space_id
      if (!space_id || !node_type) {
        throw new Error("space_id and node_type are required.");
      }

      const queryStr = aitableService.buildQueryString({ type: node_type, query });
      const url = `/v2/spaces/${space_id}/nodes${queryStr}`;

      const result: ResponseVO<{ nodes: NodeVO[] }> = await aitableService.fetchFromAPI(url, {
        method: "GET",
      });

      if (!result.success) {
        throw new Error(result.message || "Failed to search nodes");
      }

      const nodes: ToolNodeVO[] = [];

      result.data.nodes.forEach(node => {
        const { id, ...restNodeProps } = node;
        nodes.push({
          ...restNodeProps,
          node_id: id,
        })
      })

      return formatToolResponse({
        success: true,
        data: nodes
      });
    }
    catch (error) {
      console.error("Error in search_nodes:", error);
      return formatToolResponse({
        success: false,
        message: error instanceof Error ? error.message : "Unknown error occurred"
      }, true);
    }
  }
);

server.tool("list_records",
  "Read records from a datasheet with pagination, field selection, sorting, view and formula filtering. Each record includes its recordId, which update_records and delete_records need.",
  {
    node_id: z.string().describe('The ID of the datasheet (dst...) to fetch records from.'),
    sort: z.array(z.object({
      field: z.string().describe("field name"),
      order: z.enum(["asc", "desc"]).describe("Sorting order, must be 'asc' or 'desc'"),
    })).optional().describe("Sort the returned records."),
    pageNum: z.number().int().min(1).optional().describe("Page number (default 1), used with pageSize."),
    pageSize: z.number().int().min(1).max(1000).optional().describe("Records per page (default 100, max 1000)."),
    maxRecords: z.number().int().min(1).optional().describe("Maximum total number of records to return."),
    fields: z.string().optional().describe("Comma-separated field names to return, no spaces (e.g. 'Task,Status,Due Date')."),
    viewId: z.string().optional().describe("Return records from this view (viw...), in the view's own filter and order. Use list_views to find view IDs."),
    recordIds: z.array(z.string()).max(1000).optional().describe("Return only these records (rec...)."),
    filterByFormula: z.string().optional().describe("Filter with an AITable formula, e.g. '{Status}=\"Open\"' or 'AND({Status}!=\"Done\", {Client}=\"Candex\")'."),
    cellFormat: z.enum(["string", "json"]).optional().describe("'string' (default) returns every cell as display text; 'json' returns raw values such as linked record IDs, option arrays and timestamps."),
  },
  async ({ node_id, sort, pageNum, pageSize, maxRecords, fields, viewId, recordIds, filterByFormula, cellFormat }) => {
    try {
      if (!node_id) {
        throw new Error("datasheet ID is required.");
      }

      const queryStr = aitableService.buildQueryString({
        sort, pageNum, pageSize, maxRecords, fields, viewId, filterByFormula,
        recordIds: recordIds && recordIds.length > 0 ? recordIds.join(",") : undefined,
        cellFormat: cellFormat ?? "string",
        fieldKey: "name",
      });
      const endpoint = `/v1/datasheets/${node_id}/records${queryStr}`;

      const result: ResponseVO<GetRecordsResponeDataVO> = await aitableService.fetchFromAPI(endpoint, {
        method: "GET",
      });

      if (!result.success) {
        throw new Error(result.message || "Failed to list records");
      }

      return formatToolResponse({
        success: true,
        data: result.data
      });
    }
    catch (error) {
      console.error("Error in list_records:", error);
      return errorResponse(error);
    }
  }
);

server.tool("list_views",
  "List the views (viw...) of a datasheet, e.g. 'Open tasks' or 'This week'. Pass a view ID to list_records to read records the way that view filters and sorts them.",
  {
    node_id: z.string().describe('The ID of the datasheet (dst...).'),
  },
  async ({ node_id }) => {
    try {
      const result = await aitableService.getDatasheetViews(node_id);
      if (!result.success) {
        throw new Error(result.message || "Failed to list views");
      }
      return formatToolResponse({ success: true, data: result.data.views });
    }
    catch (error) {
      console.error("Error in list_views:", error);
      return errorResponse(error);
    }
  }
);

server.tool("get_fields_schema",
  "Returns the JSON schema of all fields within the specified database, This schema will be sent to LLM to help the AI understand the expected structure of the data.",
  {
    node_id: z.string().describe('The ID of the database to fetch records from.'),
  },
  async ({ node_id }) => {
    try {
      if (!node_id) {
        throw new Error("The datasheet ID (node_id) is required.");
      }
      const result = await aitableService.getDatasheetFieldsSchema(node_id);

      if (!result.success) {
        throw new Error(result.message || "Failed to fetch datasheet fields schema");
      }

      const fieldsSchema: FieldFormatJSONSchema = aitableService.getFieldsJSONSchema(result.data.fields);

      return formatToolResponse({
        success: true,
        data: fieldsSchema
      });
    }
    catch (error) {
      console.error("Error in list_database_fields:", error);
      return formatToolResponse({
        success: false,
        message: error instanceof Error ? error.message : "Unknown error occurred"
      }, true);
    }
  }
);

const attachmentSchema = z.object({
  token: z.string(),
  name: z.string(),
  size: z.number(),
  mimeType: z.string(),
  height: z.number().optional(),
  width: z.number().optional(),
  url: z.string(),
});

const fieldsDescription = 'Field values keyed by field name. Values must follow the schema from get_fields_schema: select fields by option name, dates as ISO 8601 (e.g. "2026-12-31"), linked records as arrays of record IDs. Use null to clear a cell. Unknown or computed fields are skipped and reported as warnings.';

/** Load the field schema once and convert each record's values to cells. */
async function prepareCells(
  node_id: string,
  items: { fields?: Record<string, unknown>; attachments_fields?: Record<string, unknown[]> }[],
) {
  const schemaResult = await aitableService.getDatasheetFieldsSchema(node_id);
  if (!schemaResult.success) {
    throw new Error(schemaResult.message || "Failed to fetch datasheet fields schema");
  }
  const fieldsSchema = schemaResult.data.fields;
  const warnings: string[] = [];

  const cellsList = items.map((item, index) => {
    const { cells, warnings: w } = aitableService.convertFieldValuesToCellFormat(fieldsSchema, item.fields ?? {});
    if (item.attachments_fields) {
      for (const [name, value] of Object.entries(item.attachments_fields)) {
        if (fieldsSchema.some((f) => f.name === name)) {
          cells[name] = value;
        } else {
          w.push(`Attachment field "${name}" does not exist; skipped.`);
        }
      }
    }
    warnings.push(...w.map((msg) => (items.length > 1 ? `[item ${index + 1}] ${msg}` : msg)));
    return cells;
  });

  return { cellsList, warnings };
}

server.tool("create_record",
  "Create one new record in a datasheet. Call get_fields_schema first so the values match the datasheet's fields. To create several records, use create_records.",
  {
    node_id: z.string().describe('The ID of the datasheet where the new record will be created.'),
    fields: z.record(z.any()).describe(fieldsDescription),
    attachments_fields: z.record(z.array(attachmentSchema)).optional().describe('Attachment field values keyed by field name. Get the attachment objects from upload_attachment_via_url.'),
  },
  async ({ node_id, fields, attachments_fields }) => {
    try {
      const { cellsList, warnings } = await prepareCells(node_id, [{ fields, attachments_fields }]);
      if (Object.keys(cellsList[0]).length === 0) {
        throw new Error(`No writable field values were given. ${warnings.join(" ")}`);
      }

      const result = await aitableService.createDatasheetRecord(node_id, cellsList[0]);
      if (!result.success) {
        throw new Error(result.message || "Failed to create record");
      }

      return formatToolResponse({
        success: true,
        data: { records: result.data.records },
        ...(warnings.length > 0 ? { warnings } : {}),
      });
    }
    catch (error) {
      console.error("Error in create_record:", error);
      return errorResponse(error);
    }
  }
);

server.tool("create_records",
  "Create several records in one datasheet (up to 100 per call; sent to AITable in batches of 10). Call get_fields_schema first.",
  {
    node_id: z.string().describe('The ID of the datasheet.'),
    records: z.array(z.object({
      fields: z.record(z.any()).describe(fieldsDescription),
      attachments_fields: z.record(z.array(attachmentSchema)).optional(),
    })).min(1).max(100).describe('The records to create.'),
  },
  async ({ node_id, records }) => {
    try {
      const { cellsList, warnings } = await prepareCells(node_id, records);
      const created = await aitableService.createDatasheetRecords(node_id, cellsList);
      return formatToolResponse({
        success: true,
        data: { created: created.length, records: created },
        ...(warnings.length > 0 ? { warnings } : {}),
      });
    }
    catch (error) {
      console.error("Error in create_records:", error);
      return errorResponse(error);
    }
  }
);

server.tool("update_records",
  "Update existing records: only the fields you pass change, all other fields stay as they are. Use it to change status, due dates, assignees, notes and so on. Up to 100 records per call (sent in batches of 10). Get record IDs from list_records.",
  {
    node_id: z.string().describe('The ID of the datasheet.'),
    records: z.array(z.object({
      recordId: z.string().describe('The record ID (rec...).'),
      fields: z.record(z.any()).describe(fieldsDescription),
      attachments_fields: z.record(z.array(attachmentSchema)).optional().describe('Attachment fields to set. This replaces the field\'s current attachments.'),
    })).min(1).max(100).describe('The records to update.'),
  },
  async ({ node_id, records }) => {
    try {
      const { cellsList, warnings } = await prepareCells(node_id, records);
      const updates = records
        .map((r, i) => ({ recordId: r.recordId, fields: cellsList[i] }))
        .filter((u) => Object.keys(u.fields).length > 0);

      if (updates.length === 0) {
        throw new Error(`No writable field values were given. ${warnings.join(" ")}`);
      }

      const updated = await aitableService.updateDatasheetRecords(node_id, updates);
      return formatToolResponse({
        success: true,
        data: { updated: updated.length, records: updated },
        ...(warnings.length > 0 ? { warnings } : {}),
      });
    }
    catch (error) {
      console.error("Error in update_records:", error);
      return errorResponse(error);
    }
  }
);

server.tool("delete_records",
  "Delete records from a datasheet by record ID (up to 100 per call). Destructive: confirm with the user first, and prefer updating a status field (e.g. to 'Cancelled' or 'Archived') when the history should be kept.",
  {
    node_id: z.string().describe('The ID of the datasheet.'),
    record_ids: z.array(z.string()).min(1).max(100).describe('The record IDs (rec...) to delete.'),
  },
  async ({ node_id, record_ids }) => {
    try {
      const deleted = await aitableService.deleteDatasheetRecords(node_id, record_ids);
      return formatToolResponse({ success: true, data: { deleted: deleted.length, recordIds: deleted } });
    }
    catch (error) {
      console.error("Error in delete_records:", error);
      return errorResponse(error);
    }
  }
);

const fieldDefinition = z.object({
  type: z.string().describe('Field type, e.g. "SingleText", "Text", "SingleSelect", "MultiSelect", "Number", "Currency", "Percent", "DateTime", "Checkbox", "Rating", "URL", "Email", "Phone", "Member", "OneWayLink", "TwoWayLink", "Attachment".'),
  name: z.string().describe('Field name.'),
  property: z.record(z.any()).optional().describe('Type-specific settings, e.g. {"options":[{"name":"Open"},{"name":"Done"}]} for selects, {"dateFormat":"YYYY-MM-DD","includeTime":false} for DateTime, {"foreignDatasheetId":"dst..."} for links, {"precision":0,"symbol":"Rp"} for Currency.'),
});

server.tool("create_datasheet",
  "Create a new datasheet (table) in a workspace, optionally with its fields. The first field becomes the primary field. Useful for setting up trackers such as Engagements, Tasks or Deadlines.",
  {
    space_id: z.string().describe('The workspace ID (spc...). Use list_spaces to find it.'),
    name: z.string().describe('Name of the new datasheet.'),
    description: z.string().optional(),
    folder_id: z.string().optional().describe('Folder (fod...) to create it in. Defaults to the workspace root.'),
    fields: z.array(fieldDefinition).optional().describe('Fields to create. If omitted, AITable creates default fields.'),
  },
  async ({ space_id, name, description, folder_id, fields }) => {
    try {
      const result = await aitableService.createDatasheet(space_id, {
        name,
        description,
        folderId: folder_id,
        fields,
      });
      if (!result.success) {
        throw new Error(result.message || "Failed to create datasheet");
      }
      return formatToolResponse({ success: true, data: { node_id: result.data.id, ...result.data } });
    }
    catch (error) {
      console.error("Error in create_datasheet:", error);
      return errorResponse(error);
    }
  }
);

server.tool("create_field",
  "Add a new field (column) to an existing datasheet.",
  {
    space_id: z.string().describe('The workspace ID (spc...) that contains the datasheet.'),
    node_id: z.string().describe('The datasheet ID (dst...).'),
    field: fieldDefinition,
  },
  async ({ space_id, node_id, field }) => {
    try {
      const result = await aitableService.createField(space_id, node_id, field);
      if (!result.success) {
        throw new Error(result.message || "Failed to create field");
      }
      return formatToolResponse({ success: true, data: result.data });
    }
    catch (error) {
      console.error("Error in create_field:", error);
      return errorResponse(error);
    }
  }
);

server.tool("upload_attachment_via_url",
  "Upload an attachment to the AITable server using its web URL. Returns storage information that can be passed to create_record or update_record tools to associate with a specific records.",
  {
    node_id: z.string().describe('The ID of the datasheet where the attachment will be attached after upload.'),
    attachment_url: z.string().describe('The complete web URL of the file to be uploaded.'),
    attachment_name: z.string().optional().describe('Optional custom name for the attachment after upload.'),
  },
  async ({ node_id, attachment_url, attachment_name }) => {
    try {
      if (!node_id) {
        throw new Error("The datasheet ID (node_id) is required.");
      }

      if (!attachment_url) {
        throw new Error("The attachment URL is required.");
      }

      const result: ResponseVO<attachmentVO[]> = await aitableService.uploadFileToSpace(node_id, attachment_url, attachment_name);

      if (!result.success) {
        throw new Error(result.message || "Failed to upload attachment");
      }

      return formatToolResponse({
        success: true,
        data: result
      });
    }
    catch (error) {
      console.error("Error in upload_attachment_via_url:", error);
      return formatToolResponse({
        success: false,
        message: error instanceof Error ? error.message : "Unknown error occurred"
      }, true);
    }
  }
);

// Start receiving messages on stdin and sending messages on stdout
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("AITable MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error in main():", error);
  process.exit(1);
});