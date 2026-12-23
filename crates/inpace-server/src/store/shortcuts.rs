use crate::error::{Error, Result};
use inpace_core::{
    api::{CreateShortcutRequest, UpdateShortcutRequest},
    ids::ShortcutId,
    model::Shortcut,
};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};

fn row_to_shortcut(row: &Row<'_>) -> rusqlite::Result<Shortcut> {
    Ok(Shortcut {
        id: ShortcutId(row.get("id")?),
        name: row.get("name")?,
        uri: row.get("uri")?,
        symbol: row.get("symbol")?,
        color: row.get("color")?,
        on_home: row.get::<_, i64>("on_home")? != 0,
        sort_order: row.get("sort_order")?,
        created_at_ms: row.get("created_at_ms")?,
        updated_at_ms: row.get("updated_at_ms")?,
    })
}

pub fn get(conn: &Connection, id: &ShortcutId) -> Result<Shortcut> {
    conn.prepare_cached("SELECT * FROM shortcuts WHERE id = ?1")?
        .query_row([id.as_str()], row_to_shortcut)
        .optional()?
        .ok_or(Error::NotFound("shortcut"))
}

pub fn list_all(conn: &Connection) -> Result<Vec<Shortcut>> {
    let mut stmt = conn.prepare_cached(
        "SELECT * FROM shortcuts ORDER BY sort_order ASC, created_at_ms ASC, id ASC",
    )?;
    let rows = stmt.query_map([], row_to_shortcut)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn create(tx: &Transaction<'_>, req: &CreateShortcutRequest, now_ms: i64) -> Result<Shortcut> {
    let name = req.name.trim();
    let uri = req.uri.trim();
    if name.is_empty() {
        return Err(Error::invalid("shortcut name must not be empty"));
    }
    if uri.is_empty() {
        return Err(Error::invalid("shortcut uri must not be empty"));
    }
    let shortcut = Shortcut {
        id: ShortcutId::new(),
        name: name.to_owned(),
        uri: uri.to_owned(),
        symbol: req.symbol.clone(),
        color: req.color.clone(),
        on_home: req.on_home,
        sort_order: req.sort_order,
        created_at_ms: now_ms,
        updated_at_ms: now_ms,
    };
    tx.execute(
        "INSERT INTO shortcuts (id, name, uri, symbol, color, on_home, sort_order, created_at_ms, updated_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            shortcut.id.as_str(),
            shortcut.name,
            shortcut.uri,
            shortcut.symbol,
            shortcut.color,
            i64::from(shortcut.on_home),
            shortcut.sort_order,
            shortcut.created_at_ms,
            shortcut.updated_at_ms,
        ],
    )?;
    Ok(shortcut)
}

pub fn update(
    tx: &Transaction<'_>,
    id: &ShortcutId,
    req: &UpdateShortcutRequest,
    now_ms: i64,
) -> Result<Shortcut> {
    let mut shortcut = get(tx, id)?;
    if let Some(name) = &req.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(Error::invalid("shortcut name must not be empty"));
        }
        shortcut.name = trimmed.to_owned();
    }
    if let Some(uri) = &req.uri {
        let trimmed = uri.trim();
        if trimmed.is_empty() {
            return Err(Error::invalid("shortcut uri must not be empty"));
        }
        shortcut.uri = trimmed.to_owned();
    }
    if let Some(symbol) = &req.symbol {
        shortcut.symbol = symbol.clone();
    }
    if let Some(color) = &req.color {
        shortcut.color = color.clone();
    }
    if let Some(on_home) = req.on_home {
        shortcut.on_home = on_home;
    }
    if let Some(sort_order) = req.sort_order {
        shortcut.sort_order = sort_order;
    }
    shortcut.updated_at_ms = now_ms;
    tx.execute(
        "UPDATE shortcuts SET name = ?2, uri = ?3, symbol = ?4, color = ?5, on_home = ?6, sort_order = ?7, updated_at_ms = ?8
         WHERE id = ?1",
        params![
            shortcut.id.as_str(),
            shortcut.name,
            shortcut.uri,
            shortcut.symbol,
            shortcut.color,
            i64::from(shortcut.on_home),
            shortcut.sort_order,
            shortcut.updated_at_ms,
        ],
    )?;
    Ok(shortcut)
}

pub fn delete(tx: &Transaction<'_>, id: &ShortcutId) -> Result<bool> {
    let n = tx.execute("DELETE FROM shortcuts WHERE id = ?1", [id.as_str()])?;
    Ok(n > 0)
}
