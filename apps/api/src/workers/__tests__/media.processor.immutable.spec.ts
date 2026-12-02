import { Logger } from '@nestjs/common';
import { MediaAssetStatus } from '@vewport/shared-types';
import { MediaProcessor } from '../media.processor';

describe('media worker immutable and stale-blob fences',()=>{
  function fixture(options:{immutable?:boolean;missing?:boolean;currentId?:string}={}){
    const asset={id:'asset',organizationId:'org-1',contentId:options.currentId??'blob',status:MediaAssetStatus.READY};
    const mediaRepo={findOne:jest.fn(async()=>asset),update:jest.fn()};
    const mediaContentRepo={findOne:jest.fn(async()=>options.missing?null:{id:'blob',organizationId:'org-1',isImmutable:options.immutable??true})};
    const storage={getObject:jest.fn(),putObject:jest.fn()};
    const processor=Object.create(MediaProcessor.prototype) as MediaProcessor;
    Object.assign(processor,{logger:new Logger('SyntheticImmutableWorker'),mediaRepo,mediaContentRepo,storage});
    const job={id:'job',data:{mediaId:'asset',organizationId:'org-1',contentId:'blob',storageKey:'org/org-1/media/blob.png',mimeType:'image/png'}} as Parameters<MediaProcessor['process']>[0];
    return{processor,mediaRepo,mediaContentRepo,storage,job};
  }
  beforeEach(()=>{jest.spyOn(Logger.prototype,'warn').mockImplementation(()=>undefined);jest.spyOn(Logger.prototype,'error').mockImplementation(()=>undefined);});
  afterEach(()=>jest.restoreAllMocks());
  it('does not rewrite or derive files for an immutable ready image',async()=>{
    const f=fixture();expect(await f.processor.process(f.job)).toEqual({status:MediaAssetStatus.READY});
    expect(f.mediaContentRepo.findOne).toHaveBeenCalledWith({where:{id:'blob',organizationId:'org-1'}});
    expect(f.storage.getObject).not.toHaveBeenCalled();expect(f.storage.putObject).not.toHaveBeenCalled();expect(f.mediaRepo.update).not.toHaveBeenCalled();
  });
  it('drops a stale job rather than redirecting writes to a replaced blob',async()=>{
    const f=fixture({currentId:'replacement'});await f.processor.process(f.job);
    expect(f.mediaContentRepo.findOne).not.toHaveBeenCalled();expect(f.storage.getObject).not.toHaveBeenCalled();
  });
  it('fails closed if the blob cannot be read within the organization',async()=>{
    const f=fixture({missing:true});await expect(f.processor.process(f.job)).rejects.toThrow('Media authority read unavailable');
    expect(f.storage.getObject).not.toHaveBeenCalled();expect(f.mediaRepo.update).not.toHaveBeenCalled();
  });
});
