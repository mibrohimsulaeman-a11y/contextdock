CREATE VIRTUAL TABLE IF NOT EXISTS content_fts USING fts5(
  path, content, content='content_chunks', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
CREATE TRIGGER IF NOT EXISTS memory_chunks_insert AFTER INSERT ON content_chunks BEGIN
  INSERT INTO content_fts(rowid,path,content) VALUES(new.id,new.path,new.content);
END;
CREATE TRIGGER IF NOT EXISTS memory_chunks_delete AFTER DELETE ON content_chunks BEGIN
  INSERT INTO content_fts(content_fts,rowid,path,content)
    VALUES('delete',old.id,old.path,old.content);
END;
CREATE TRIGGER IF NOT EXISTS memory_chunks_update AFTER UPDATE OF path,content ON content_chunks BEGIN
  INSERT INTO content_fts(content_fts,rowid,path,content)
    VALUES('delete',old.id,old.path,old.content);
  INSERT INTO content_fts(rowid,path,content) VALUES(new.id,new.path,new.content);
END;
