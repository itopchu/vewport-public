import { v4 as uuidv4 } from 'uuid';

type IdGenerator = () => string;

let generator: IdGenerator = uuidv4;

export function newId(): string {
  return generator();
}

export function setIdGenerator(fn: IdGenerator | null): void {
  generator = fn ?? uuidv4;
}
