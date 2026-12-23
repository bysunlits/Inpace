use crate::error::{Error, Result};
use inpace_core::{
    api::{CreateNoteFolderRequest, CreateNoteRequest, UpdateNoteFolderRequest, UpdateNoteRequest},
    ids::{NoteFolderId, NoteId},
    model::{Note, NoteFolder},
};
use rusqlite::{Connection, OptionalExtension, Row, Transaction, params};

fn row_to_folder(row: &Row<'_>) -> rusqlite::Result<NoteFolder> {
    Ok(NoteFolder {
        id: NoteFolderId(row.get("id")?),
        name: row.get("name")?,
        symbol: row.get("symbol")?,
        on_home: row.get::<_, i64>("on_home")? != 0,
        sort_order: row.get("sort_order")?,
        created_at_ms: row.get("created_at_ms")?,
        updated_at_ms: row.get("updated_at_ms")?,
    })
}

fn row_to_note(row: &Row<'_>) -> rusqlite::Result<Note> {
    Ok(Note {
        id: NoteId(row.get("id")?),
        folder_id: row
            .get::<_, Option<String>>("folder_id")?
            .map(NoteFolderId),
        title: row.get("title")?,
        content: row.get("content")?,
        pinned: row.get::<_, i64>("pinned")? != 0,
        sort_order: row.get("sort_order")?,
        created_at_ms: row.get("created_at_ms")?,
        updated_at_ms: row.get("updated_at_ms")?,
    })
}

pub fn get_folder(conn: &Connection, id: &NoteFolderId) -> Result<NoteFolder> {
    conn.prepare_cached("SELECT * FROM note_folders WHERE id = ?1")?
        .query_row([id.as_str()], row_to_folder)
        .optional()?
        .ok_or(Error::NotFound("note folder"))
}

pub fn list_folders(conn: &Connection) -> Result<Vec<NoteFolder>> {
    let mut stmt = conn.prepare_cached(
        "SELECT * FROM note_folders ORDER BY sort_order ASC, created_at_ms ASC, id ASC",
    )?;
    let rows = stmt.query_map([], row_to_folder)?;
    let mut out = Vec::new();
    for row in rows {
        out.push(row?);
    }
    Ok(out)
}

pub fn create_folder(
    tx: &Transaction<'_>,
    req: &CreateNoteFolderRequest,
    now_ms: i64,
) -> Result<NoteFolder> {
    let name = req.name.trim();
    if name.is_empty() {
        return Err(Error::invalid("note folder name must not be empty"));
    }
    let folder = NoteFolder {
        id: NoteFolderId::new(),
        name: name.to_owned(),
        symbol: req.symbol.clone(),
        on_home: req.on_home,
        sort_order: req.sort_order,
        created_at_ms: now_ms,
        updated_at_ms: now_ms,
    };
    tx.execute(
        "INSERT INTO note_folders (id, name, symbol, on_home, sort_order, created_at_ms, updated_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            folder.id.as_str(),
            folder.name,
            folder.symbol,
            i64::from(folder.on_home),
            folder.sort_order,
            folder.created_at_ms,
            folder.updated_at_ms,
        ],
    )?;
    Ok(folder)
}

pub fn update_folder(
    tx: &Transaction<'_>,
    id: &NoteFolderId,
    req: &UpdateNoteFolderRequest,
    now_ms: i64,
) -> Result<NoteFolder> {
    let mut folder = get_folder(tx, id)?;
    if let Some(name) = &req.name {
        let trimmed = name.trim();
        if trimmed.is_empty() {
            return Err(Error::invalid("note folder name must not be empty"));
        }
        folder.name = trimmed.to_owned();
    }
    if let Some(symbol) = &req.symbol {
        folder.symbol = symbol.clone();
    }
    if let Some(on_home) = req.on_home {
        folder.on_home = on_home;
    }
    if let Some(sort_order) = req.sort_order {
        folder.sort_order = sort_order;
    }
    folder.updated_at_ms = now_ms;
    tx.execute(
        "UPDATE note_folders SET name = ?2, symbol = ?3, on_home = ?4, sort_order = ?5, updated_at_ms = ?6 WHERE id = ?1",
        params![
            folder.id.as_str(),
            folder.name,
            folder.symbol,
            i64::from(folder.on_home),
            folder.sort_order,
            folder.updated_at_ms,
        ],
    )?;
    Ok(folder)
}

pub fn delete_folder(tx: &Transaction<'_>, id: &NoteFolderId) -> Result<bool> {
    let n = tx.execute("DELETE FROM note_folders WHERE id = ?1", [id.as_str()])?;
    Ok(n > 0)
}

pub fn get_note(conn: &Connection, id: &NoteId) -> Result<Note> {
    conn.prepare_cached("SELECT * FROM notes WHERE id = ?1")?
        .query_row([id.as_str()], row_to_note)
        .optional()?
        .ok_or(Error::NotFound("note"))
}

pub fn list_notes(conn: &Connection, folder_id: Option<&NoteFolderId>) -> Result<Vec<Note>> {
    if let Some(fid) = folder_id {
        let mut stmt = conn.prepare_cached(
            "SELECT * FROM notes WHERE folder_id = ?1
             ORDER BY pinned DESC, sort_order ASC, updated_at_ms DESC, id ASC",
        )?;
        let rows = stmt.query_map([fid.as_str()], row_to_note)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    } else {
        let mut stmt = conn.prepare_cached(
            "SELECT * FROM notes
             ORDER BY pinned DESC, sort_order ASC, updated_at_ms DESC, id ASC",
        )?;
        let rows = stmt.query_map([], row_to_note)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }
}

pub fn create_note(tx: &Transaction<'_>, req: &CreateNoteRequest, now_ms: i64) -> Result<Note> {
    let title = req.title.trim();
    if title.is_empty() {
        return Err(Error::invalid("note title must not be empty"));
    }
    if let Some(fid) = &req.folder_id {
        get_folder(tx, fid)?;
    }
    let note = Note {
        id: NoteId::new(),
        folder_id: req.folder_id.clone(),
        title: title.to_owned(),
        content: req.content.clone(),
        pinned: req.pinned,
        sort_order: req.sort_order,
        created_at_ms: now_ms,
        updated_at_ms: now_ms,
    };
    tx.execute(
        "INSERT INTO notes (id, folder_id, title, content, pinned, sort_order, created_at_ms, updated_at_ms)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            note.id.as_str(),
            note.folder_id.as_ref().map(NoteFolderId::as_str),
            note.title,
            note.content,
            i64::from(note.pinned),
            note.sort_order,
            note.created_at_ms,
            note.updated_at_ms,
        ],
    )?;
    Ok(note)
}

pub fn update_note(
    tx: &Transaction<'_>,
    id: &NoteId,
    req: &UpdateNoteRequest,
    now_ms: i64,
) -> Result<Note> {
    let mut note = get_note(tx, id)?;
    if let Some(folder_id) = &req.folder_id {
        if let Some(fid) = folder_id {
            get_folder(tx, fid)?;
        }
        note.folder_id = folder_id.clone();
    }
    if let Some(title) = &req.title {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err(Error::invalid("note title must not be empty"));
        }
        note.title = trimmed.to_owned();
    }
    if let Some(content) = &req.content {
        note.content = content.clone();
    }
    if let Some(pinned) = req.pinned {
        note.pinned = pinned;
    }
    if let Some(sort_order) = req.sort_order {
        note.sort_order = sort_order;
    }
    note.updated_at_ms = now_ms;
    tx.execute(
        "UPDATE notes SET folder_id = ?2, title = ?3, content = ?4, pinned = ?5, sort_order = ?6, updated_at_ms = ?7 WHERE id = ?1",
        params![
            note.id.as_str(),
            note.folder_id.as_ref().map(NoteFolderId::as_str),
            note.title,
            note.content,
            i64::from(note.pinned),
            note.sort_order,
            note.updated_at_ms,
        ],
    )?;
    Ok(note)
}

pub fn delete_note(tx: &Transaction<'_>, id: &NoteId) -> Result<bool> {
    let n = tx.execute("DELETE FROM notes WHERE id = ?1", [id.as_str()])?;
    Ok(n > 0)
}
