export interface DocumentRecord {
  id: string;
  filename: string;
  pages: number;
  chunks: number;
  sizeBytes: number;
  createdAt: string;
}

export interface ChunkRecord {
  id: string;
  documentId: string;
  page: number;
  index: number;
  text: string;
  embedding: number[];
}

export interface SearchHit {
  chunkId: string;
  documentId: string;
  filename: string;
  page: number;
  text: string;
  /** Cosine similarity, higher is closer (1 = identical direction). */
  score: number;
}

export interface VectorStore {
  init(): Promise<void>;
  addDocument(doc: DocumentRecord, chunks: ChunkRecord[]): Promise<void>;
  listDocuments(): Promise<DocumentRecord[]>;
  deleteDocument(id: string): Promise<boolean>;
  search(embedding: number[], topK: number): Promise<SearchHit[]>;
  close(): Promise<void>;
}
