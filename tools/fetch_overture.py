import pyarrow.fs as fs, pyarrow.dataset as ds, pyarrow.parquet as pq, os, time, sys
theme,typ,out=sys.argv[1],sys.argv[2],sys.argv[3]
W,S,E,N=54.30,24.38,54.48,24.54
s3=fs.S3FileSystem(anonymous=True,region='us-west-2',proxy_options=os.environ['HTTPS_PROXY'],tls_ca_file_path='/root/.ccr/ca-bundle.crt')
d=ds.dataset(f'overturemaps-us-west-2/release/2026-11-18.0/theme={theme}/type={typ}/',filesystem=s3,format='parquet')
f=(ds.field('bbox','xmin')<E)&(ds.field('bbox','xmax')>W)&(ds.field('bbox','ymin')<N)&(ds.field('bbox','ymax')>S)
t=time.time()
cols=[c for c in d.schema.names if c in ('id','geometry','bbox','height','num_floors','class','subclass','names','categories','sources','confidence','basic_category','taxonomy','is_underground','level','surface')]
tbl=d.to_table(filter=f,columns=cols,batch_readahead=4,fragment_readahead=16)
pq.write_table(tbl,out); print(out,tbl.num_rows,round(time.time()-t),'s')
