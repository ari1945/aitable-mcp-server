# AITable MCP Server

A Model Context Protocol server that provides read and write access to [AITable.ai](https://aitable.ai). This server enables LLMs to list spaces, search nodes, read, create, update and delete records, create datasheets and fields, and upload attachments in AITable.ai.

<a href="https://glama.ai/mcp/servers/@apitable/aitable-mcp-server">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/@apitable/aitable-mcp-server/badge" alt="AITable Server MCP server" />
</a>

## Tools

| Tool Name                 | Available | Description |
| ------------------------- | --------- | ----------- |
| list_spaces               | ✅ | Lists the workspaces the authenticated user can access. |
| search_nodes              | ✅ | Finds datasheets, folders, forms, etc. in a workspace by type and name. |
| list_records              | ✅ | Reads records with pagination, sorting, field selection, view, `recordIds` and `filterByFormula` filtering. `cellFormat: "json"` returns raw values (linked record IDs, timestamps). |
| list_views                | ✅ | Lists the views of a datasheet, so records can be read through a saved view. |
| get_fields_schema         | ✅ | Returns the JSON schema of a datasheet's fields. |
| create_record             | ✅ | Creates one record. |
| create_records            | ✅ | Creates up to 100 records per call (sent in batches of 10). |
| update_records            | ✅ | Partially updates up to 100 records per call (PATCH: untouched fields stay as they are). `null` clears a cell. |
| delete_records            | ✅ | Deletes up to 100 records per call. Destructive. |
| create_datasheet          | ✅ | Creates a datasheet, optionally with its fields. |
| create_field              | ✅ | Adds a field to an existing datasheet. |
| upload_attachment_via_url | ✅ | Uploads a file from a URL and returns an attachment object for create/update. |

### Field value conventions (write tools)

- Values are keyed by **field name**.
- SingleSelect / MultiSelect: option **names** (unknown names are reported as warnings).
- DateTime: ISO 8601 (`2026-12-31` or `2026-12-31T09:00:00+07:00`) or a millisecond timestamp; converted to a timestamp before writing.
- OneWayLink / TwoWayLink: arrays of record IDs (`rec...`). Member: arrays of unit IDs.
- Computed fields (Formula, LookUp, AutoNumber, Created/LastModified time/by) cannot be written and are reported as warnings.
- Unknown field names are skipped and reported in `warnings` instead of being dropped silently.

### Changes in this fork (v1.1.0)

- Added `update_records`, `delete_records`, `create_records`, `list_views`, `create_datasheet`, `create_field`.
- Fixed: `list_records` ignored `filterByFormula`; it is now sent to the API.
- Fixed: MultiSelect values were sent as option IDs; they are now sent as option names.
- Fixed: DateTime values are sent as millisecond timestamps.
- Fixed: the "Email" field type was not recognised (trailing space in the type name).
- Fixed: a missing API key logged to stdout, which corrupts the stdio MCP stream; diagnostics now go to stderr.
- Errors now include the HTTP status and AITable's message; non-JSON responses no longer crash the tool.

## Environment Variables

- `AITABLE_API_KEY`: Your AITable personal access token.
- `AITABLE_BASE_URL`: The base URL of the AITable API. Defaults to `https://aitable.ai/fusion`. You can set it to `{YOUR_CUSTOM_BASE_URL}` if you are using the APITable(the open-source version of AITable).

## Usage

You can use this server in MCP client such as [Claude Desktop](https://claude.ai/download), [CherryStudio](https://www.cherry-ai.com/), etc.

**Claude Desktop**
In the case of Claude Desktop, you need to add the following configuration information to the "mcpServers" section of the `claude_desktop_config.json` file:

For Linux, MacOS:

```json
{
  "mcpServers": {
    "aitable": {
      "command": "npx",
      "args": [
        "-y",
        "/ABSOLUTE/PATH/TO/PARENT/FOLDER/aitable-mcp-server"
      ],
      "env": {
        "AITABLE_API_KEY": "YOUR_API_KEY"
      }
    }
  }
}
```

For Windows:

```json
{
  "mcpServers": {
    "aitable": {
      "command": "npx",
      "args": [
        "-y",
        "D:\\ABSOLUTE\\PATH\\TO\\PARENT\\FOLDER\\aitable-mcp-server"
      ],
      "env": {
        "AITABLE_API_KEY": "YOUR_API_KEY"
      }
    }
  }
}
```

Replace `YOUR_API_KEY` with your AITable personal access token and `/ABSOLUTE/PATH/TO/PARENT/FOLDER/aitable-mcp-server` with the absolute path to the parent folder of this repository.

**CherryStudio**
If you are using the CherryStudio as MCP client and Windows system, your configuration should look like this:

```json
{
  "mcpServers": {
    "aitable": {
      "command": "cmd",
      "args": [
        "/c",
        "npx",
        "-y",
        "D:\\ABSOLUTE\\PATH\\TO\\PARENT\\FOLDER\\aitable-mcp-server"
      ],
      "env": {
        "AITABLE_API_KEY": "YOUR_API_KEY"
      }
    }
  }
}
```

## Debug

The [MCP inspector](https://github.com/modelcontextprotocol/inspector) is a developer tool for testing and debugging MCP servers.

To inspect an MCP server implementation, there's no need to clone the MCP inspector repo. Instead, use `npx`. For example, AITable MCP server is built at `dist/index.js`. Arguments are passed directly to your server, while environment variables can be set using the `-e` flag:

```bash
npx @modelcontextprotocol/inspector -e AITABLE_API_KEY={YOUR_API_KEY} node build/index.js
```

The other way is to clone the MCP inspector repo and connect the AITable MCP server in the inspector interface.

```bash
cd path/to/inspector/
npm start -- -e AITABLE_API_KEY={YOUR_API_KEY}
```