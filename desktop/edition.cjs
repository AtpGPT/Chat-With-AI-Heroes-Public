/** Keep page <title> changes from erasing the preview identity. Ordinary windows are untouched. */
function attachEditionTitle(win,edition){
 if(edition!=='preview')return;
 const title='Chat With AI Heroes 確認版';
 win.setTitle(title);
 win.on('page-title-updated',event=>{event.preventDefault();win.setTitle(title);});
}
module.exports={attachEditionTitle};
