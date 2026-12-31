import { type ArgumentMetadata, Injectable, ParseUUIDPipe } from '@nestjs/common';

// An id of a URL, as the database writes it: code compares the two as text, and a UUID in capitals is as good
@Injectable()
export class ParseIdPipe extends ParseUUIDPipe {
  override async transform(value: string, metadata: ArgumentMetadata): Promise<string> {
    // never without a value: no route takes an id as optional
    return (await super.transform(value, metadata))!.toLowerCase();
  }
}
