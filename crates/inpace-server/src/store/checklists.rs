use crate::{
    error::{Error, Result},
    store::shortcuts,
};
use inpace_core::{
    api::{
        ChecklistView, CreateChecklistItemRequest, CreateChecklistRequest,
        UpdateChecklistItemRequest, UpdateChecklistRequest,
    },
    ids::{ChecklistId, ChecklistItemId, ShortcutId},
    model::{Checklist, ChecklistItem},
    rules,
};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};
use std::collections::HashMap;

fn row_to_checklist(row: &Row<'_>) -> rusqlite::Result<Checklist> {
    Ok(Checklist {
        id: ChecklistId(row.get("id")?),
        name: row.get("name")?,
        symbol: row.get("symbol")?,
        reset_at_day_start: row.get::<_, i64>("reset_at_day_start")? != 0,
        on_home: row.get::<_, i64>("on_home")? != 0,
        sort_order: row.get("sort_order")?,
        created_at_ms: row.get("created_at_ms")?,
        updated_at_ms: row.get("updated_at_ms")?,
    })
}

fn row_to_item(row: &Row<'_>) -> rusqlite::Result<ChecklistItem> {
    Ok(ChecklistItem {
        id: ChecklistItemId(row.get("id")?),
        checklist_id: ChecklistId(row.get("checklist_id")?),
        title: row.get("title")?,
        checked: row.get::<_, i64>("checked")? != 0,
        sort_order: row.get("sort_order")?,
        sub_checklist_id: row
            .get::<_, Option<String>>("sub_checklist_id")?
            .map(ChecklistId),
        shortcut_id: row
            .get::<_, Option<String>>("shortcut_id")?
            .map(ShortcutId),
        created_at_ms: row.get("created_at_ms")?,
        updated_at_ms: row.get("updated_at_ms")?,
    })
}

pub fn load(conn: &Connection, id: &ChecklistId) -> Result<Option<Checklist>> {
    Ok(conn
        .prepare_cached("SELECT * FROM checklists WHERE id = ?1")?
        .query_row([id.as_str()], row_to_checklist)
        .optional()?)
}

pub fn get(conn: &Connection, id: &ChecklistId) -> Result<Checklist> {
    load(conn, id)?.ok_or(Error::NotFound("checklist"))
}

pub fn get_item(conn: &Connection, id: &ChecklistItemId) -> Result<ChecklistItem> {
    conn.prepare_cached("SELECT * FROM checklist_items WHERE id = ?1")?
        .query_row([id.as_str()], row_to_item)
        .optional()?
        .ok_or(Error::NotFound("checklist item"))
}

pub fn list_all(conn: &Connection) -> Result<Vec<Checklist>> {
    let mut stmt = conn.prepare_cached(
        "SELECT * FROM checklists ORDER BY sort_order ASC, created_at_ms ASC, id ASC",
    )?;
    let rows = stmt.query_map([], row_to_checklist)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn items_grouped_by_checklist(
    conn: &Connection,
) -> Result<HashMap<ChecklistId, Vec<ChecklistItem>>> {
    let mut stmt = conn.prepare_cached(
        "SELECT * FROM checklist_items ORDER BY sort_order ASC, created_at_ms ASC, id ASC",
    )?;
    let rows = stmt.query_map([], row_to_item)?;
    let mut map: HashMap<ChecklistId, Vec<ChecklistItem>> = HashMap::new();
    for row in rows {
        let item = row?;
        map.entry(item.checklist_id.clone()).or_default().push(item);
    }
    Ok(map)
}

pub fn list_all_views(conn: &Connection) -> Result<Vec<ChecklistView>> {
    let checklists = list_all(conn)?;
    let mut grouped = items_grouped_by_checklist(conn)?;
    Ok(checklists
        .into_iter()
        .map(|checklist| {
            let items = grouped.remove(&checklist.id).unwrap_or_default();
            ChecklistView { checklist, items }
        })
        .collect())
}

pub fn get_view(conn: &Connection, id: &ChecklistId) -> Result<ChecklistView> {
    let checklist = get(conn, id)?;
    let mut stmt = conn.prepare_cached(
        "SELECT * FROM checklist_items WHERE checklist_id = ?1 ORDER BY sort_order ASC, created_at_ms ASC, id ASC",
    )?;
    let rows = stmt.query_map([id.as_str()], row_to_item)?;
    let mut items = Vec::new();
    for row in rows {
        items.push(row?);
    }
    Ok(ChecklistView { checklist, items })
}

pub fn create(
    tx: &Transaction<'_>,
    req: &CreateChecklistRequest,
    now_ms: i64,
) -> Result<Checklist> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(Error::invalid("checklist name must not be empty"));
    }
    let checklist = Checklist {
        id: ChecklistId::new(),
        name: name.to_owned(),
        symbol: req.symbol.clone(),
        reset_at_day_start: req.reset_at_day_start,
        on_home: req.on_home,
        sort_order: req.sort_order,
        created_at_ms: now_ms,
        updated_at_ms: now_ms,
    };
    tx.execute(
        "INSERT INTO checklists (id, name, symbol, reset_at_day_start, on_home, sort_order, created_at_ms, updated_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            checklist.id.as_str(),
            checklist.name,
            checklist.symbol,
            i64::from(checklist.reset_at_day_start),
            i64::from(checklist.on_home),
            checklist.sort_order,
            checklist.created_at_ms,
            checklist.updated_at_ms,
        ],
    )?;
    Ok(checklist)
}

pub fn update(
    tx: &Transaction<'_>,
    id: &ChecklistId,
    req: &UpdateChecklistRequest,
    now_ms: i64,
) -> Result<Checklist> {
    let mut checklist = get(tx, id)?;
    if let Some(name) = &req.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(Error::invalid("checklist name must not be empty"));
        }
        checklist.name = trimmed.to_owned();
    }
    if let Some(symbol) = &req.symbol {
        checklist.symbol = symbol.clone();
    }
    if let Some(reset) = req.reset_at_day_start {
        checklist.reset_at_day_start = reset;
    }
    if let Some(on_home) = req.on_home {
        checklist.on_home = on_home;
    }
    if let Some(sort_order) = req.sort_order {
        checklist.sort_order = sort_order;
    }
    checklist.updated_at_ms = now_ms;
    tx.execute(
        "UPDATE checklists SET name = ?2, symbol = ?3, reset_at_day_start = ?4, on_home = ?5, sort_order = ?6, updated_at_ms = ?7
         WHERE id = ?1",
        params![
            checklist.id.as_str(),
            checklist.name,
            checklist.symbol,
            i64::from(checklist.reset_at_day_start),
            i64::from(checklist.on_home),
            checklist.sort_order,
            checklist.updated_at_ms,
        ],
    )?;
    Ok(checklist)
}

pub fn delete(tx: &Transaction<'_>, id: &ChecklistId) -> Result<bool> {
    let n = tx.execute("DELETE FROM checklists WHERE id = ?1", [id.as_str()])?;
    Ok(n > 0)
}

fn validate_item_links(
    conn: &Connection,
    checklist_id: &ChecklistId,
    sub_checklist_id: Option<&ChecklistId>,
    shortcut_id: Option<&ShortcutId>,
) -> Result<()> {
    if let Some(sid) = shortcut_id {
        shortcuts::get(conn, sid)?;
    }
    if let Some(sub_id) = sub_checklist_id {
        get(conn, sub_id)?;
        let grouped = items_grouped_by_checklist(conn)?;
        let mut edges: HashMap<ChecklistId, Vec<ChecklistId>> = HashMap::new();
        for (cid, items) in grouped {
            let subs: Vec<ChecklistId> = items
                .into_iter()
                .filter_map(|i| i.sub_checklist_id)
                .collect();
            if !subs.is_empty() {
                edges.insert(cid, subs);
            }
        }
        if rules::would_create_checklist_cycle(checklist_id, sub_id, &edges) {
            return Err(Error::invalid("sub_checklist_id would create a cycle"));
        }
    }
    Ok(())
}

pub fn create_item(
    tx: &Transaction<'_>,
    checklist_id: &ChecklistId,
    req: &CreateChecklistItemRequest,
    now_ms: i64,
) -> Result<ChecklistItem> {
    get(tx, checklist_id)?;
    let title = req.title.trim();
    if title.is_empty() {
        return Err(Error::invalid("checklist item title must not be empty"));
    }
    validate_item_links(
        tx,
        checklist_id,
        req.sub_checklist_id.as_ref(),
        req.shortcut_id.as_ref(),
    )?;
    let item = ChecklistItem {
        id: ChecklistItemId::new(),
        checklist_id: checklist_id.clone(),
        title: title.to_owned(),
        checked: req.checked,
        sort_order: req.sort_order,
        sub_checklist_id: req.sub_checklist_id.clone(),
        shortcut_id: req.shortcut_id.clone(),
        created_at_ms: now_ms,
        updated_at_ms: now_ms,
    };
    tx.execute(
        "INSERT INTO checklist_items (
            id, checklist_id, title, checked, sort_order, sub_checklist_id, shortcut_id, created_at_ms, updated_at_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            item.id.as_str(),
            item.checklist_id.as_str(),
            item.title,
            i64::from(item.checked),
            item.sort_order,
            item.sub_checklist_id.as_ref().map(ChecklistId::as_str),
            item.shortcut_id.as_ref().map(ShortcutId::as_str),
            item.created_at_ms,
            item.updated_at_ms,
        ],
    )?;
    Ok(item)
}

pub fn update_item(
    tx: &Transaction<'_>,
    item_id: &ChecklistItemId,
    req: &UpdateChecklistItemRequest,
    now_ms: i64,
) -> Result<ChecklistItem> {
    let mut item = get_item(tx, item_id)?;
    if let Some(title) = &req.title {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err(Error::invalid("checklist item title must not be empty"));
        }
        item.title = trimmed.to_owned();
    }
    if let Some(checked) = req.checked {
        item.checked = checked;
    }
    if let Some(sort_order) = req.sort_order {
        item.sort_order = sort_order;
    }
    if let Some(sub) = &req.sub_checklist_id {
        item.sub_checklist_id = sub.clone();
    }
    if let Some(shortcut) = &req.shortcut_id {
        item.shortcut_id = shortcut.clone();
    }
    validate_item_links(
        tx,
        &item.checklist_id,
        item.sub_checklist_id.as_ref(),
        item.shortcut_id.as_ref(),
    )?;
    item.updated_at_ms = now_ms;
    tx.execute(
        "UPDATE checklist_items SET
            title = ?2, checked = ?3, sort_order = ?4, sub_checklist_id = ?5, shortcut_id = ?6, updated_at_ms = ?7
         WHERE id = ?1",
        params![
            item.id.as_str(),
            item.title,
            i64::from(item.checked),
            item.sort_order,
            item.sub_checklist_id.as_ref().map(ChecklistId::as_str),
            item.shortcut_id.as_ref().map(ShortcutId::as_str),
            item.updated_at_ms,
        ],
    )?;
    Ok(item)
}

pub fn delete_item(tx: &Transaction<'_>, item_id: &ChecklistItemId) -> Result<bool> {
    let n = tx.execute("DELETE FROM checklist_items WHERE id = ?1", [item_id.as_str()])?;
    Ok(n > 0)
}

/// Resets all checked items on checklists that have `reset_at_day_start = true`.
pub fn reset_daily_checklists(tx: &Transaction<'_>, now_ms: i64) -> Result<usize> {
    let n = tx.execute(
        "UPDATE checklist_items SET checked = 0, updated_at_ms = ?1
         WHERE checked != 0
           AND checklist_id IN (SELECT id FROM checklists WHERE reset_at_day_start != 0)",
        [now_ms],
    )?;
    Ok(n)
}
